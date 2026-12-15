using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

sealed class PdfJobs(NpgsqlDataSource db, ILogger<PdfJobs> logger) : BackgroundService
{
    private sealed record Claim(Guid Id, Guid Lease, byte[] Bytes, int Attempts);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static void Map(RouteGroupBuilder admin)
    {
        var group = admin.MapGroup("/importacoes/pdf/lotes");
        group.MapPost("", Enqueue).TrackImportFailure("Agendamento de leitura do PDF");
        group.MapGet("", List);
        group.MapGet("/{id:guid}", Read);
        group.MapGet("/{id:guid}/arquivo", Download);
    }

    private static async Task<IResult> Enqueue(HttpRequest request, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        (string Filename, byte[] Bytes) upload;
        try { upload = await PdfImportEndpoints.ReadUpload(request, ct); }
        catch (PdfReadException error) { return Results.BadRequest(error.Message); }
        var model = request.Query["modelo"].ToString();
        if (model.Length == 0) model = "auto";
        if (model is not ("auto" or "generic" or "kallas")) return Results.BadRequest("Modo de leitura inválido.");

        await using var connection = await db.OpenConnectionAsync(ct);
        await using var transaction = await connection.BeginTransactionAsync(ct);
        await using var capacity = new NpgsqlCommand("SELECT id FROM saas_tenants WHERE id=@tenant FOR UPDATE", connection, transaction);
        capacity.Parameters.AddWithValue("tenant", tenant.Id);
        await capacity.ExecuteScalarAsync(ct);
        var id = Guid.NewGuid();
        await using var command = new NpgsqlCommand("""
            INSERT INTO pdf_jobs(id, tenant_id, filename, model, original_file)
            SELECT @id, @tenant, @name, @model, @file
            WHERE (SELECT count(*) FROM pdf_jobs WHERE tenant_id=@tenant AND expires_at>now()) < 20
            """, connection, transaction);
        command.Parameters.AddWithValue("id", id);
        command.Parameters.AddWithValue("tenant", tenant.Id);
        command.Parameters.AddWithValue("name", upload.Filename);
        command.Parameters.AddWithValue("model", model);
        command.Parameters.AddWithValue("file", upload.Bytes);
        if (await command.ExecuteNonQueryAsync(ct) == 0)
            return Results.Conflict("Esta imobiliária atingiu o limite de 20 lotes de PDF em 24 horas.");
        await transaction.CommitAsync(ct);
        return Results.Accepted($"/api/admin/importacoes/pdf/lotes/{id}", new { id });
    }

    private static async Task<IResult> List(NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        await using var command = db.CreateCommand("""
            SELECT id, filename, state, created_at FROM pdf_jobs
            WHERE tenant_id=@tenant AND expires_at>now() ORDER BY created_at DESC LIMIT 20
            """);
        command.Parameters.AddWithValue("tenant", tenant.Id);
        await using var reader = await command.ExecuteReaderAsync(ct);
        var items = new List<object>();
        while (await reader.ReadAsync(ct))
            items.Add(new { id = reader.GetGuid(0), filename = reader.GetString(1), state = reader.GetString(2),
                createdAt = reader.GetDateTime(3) });
        return Results.Ok(items);
    }

    private static async Task<IResult> Read(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        await using var command = db.CreateCommand("""
            SELECT filename, model, state, result, error FROM pdf_jobs
            WHERE tenant_id=@tenant AND id=@id AND expires_at>now()
            """);
        command.Parameters.AddWithValue("id", id);
        command.Parameters.AddWithValue("tenant", tenant.Id);
        await using var reader = await command.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) return Results.NotFound();
        return Results.Ok(new { filename = reader.GetString(0), model = reader.GetString(1), state = reader.GetString(2),
            result = reader.IsDBNull(3) ? null : JsonSerializer.Deserialize<PdfReading>(reader.GetString(3), Json),
            error = reader.IsDBNull(4) ? null : reader.GetString(4) });
    }

    private static async Task<IResult> Download(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        await using var command = db.CreateCommand("""
            SELECT original_file, filename FROM pdf_jobs
            WHERE tenant_id=@tenant AND id=@id AND expires_at>now()
            """);
        command.Parameters.AddWithValue("id", id);
        command.Parameters.AddWithValue("tenant", tenant.Id);
        await using var reader = await command.ExecuteReaderAsync(ct);
        return await reader.ReadAsync(ct)
            ? Results.File(reader.GetFieldValue<byte[]>(0), "application/pdf", reader.GetString(1))
            : Results.NotFound();
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (await Take(ct) is { } job)
                {
                    try
                    {
                        var result = await PdfImportEndpoints.ReadPdf(job.Bytes, ct, queued: true);
                        await Finish(job, result, null, false, ct);
                    }
                    catch (PdfReadException error)
                    {
                        await Finish(job, null, error.Message, error.Status >= 500, ct);
                    }
                    continue;
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception error)
            {
                logger.LogError(error, "Falha no processamento da fila de PDFs");
            }
            await Task.Delay(TimeSpan.FromSeconds(2), ct);
        }
    }

    private async Task<Claim?> Take(CancellationToken ct)
    {
        await using var cleanup = db.CreateCommand("""
            DELETE FROM pdf_jobs WHERE expires_at<=now();
            UPDATE pdf_jobs SET state='failed', lease_id=NULL, error='Leitura interrompida após três tentativas.'
            WHERE state='running' AND attempts=3 AND available_at<=now();
            """);
        await cleanup.ExecuteNonQueryAsync(ct);
        var lease = Guid.NewGuid();
        await using var command = db.CreateCommand("""
            WITH candidate AS (
                SELECT id FROM pdf_jobs WHERE state IN ('queued','running') AND attempts<3
                    AND available_at<=now() AND expires_at>now()
                    AND EXISTS (SELECT 1 FROM saas_tenants WHERE id=pdf_jobs.tenant_id AND status='active')
                ORDER BY available_at, created_at FOR UPDATE SKIP LOCKED LIMIT 1
            )
            UPDATE pdf_jobs AS j SET state='running', attempts=j.attempts+1, lease_id=@lease,
                available_at=now()+interval '2 minutes'
            FROM candidate WHERE j.id=candidate.id RETURNING j.id, j.original_file, j.attempts
            """);
        command.Parameters.AddWithValue("lease", lease);
        await using var reader = await command.ExecuteReaderAsync(ct);
        return await reader.ReadAsync(ct) ? new Claim(reader.GetGuid(0), lease, reader.GetFieldValue<byte[]>(1), reader.GetInt32(2)) : null;
    }

    private async Task Finish(Claim job, PdfReading? result, string? error, bool retryable, CancellationToken ct)
    {
        var retry = retryable && job.Attempts < 3;
        await using var command = db.CreateCommand("""
            UPDATE pdf_jobs SET state=@state, lease_id=NULL, result=@result, error=@error,
                available_at=now()+interval '10 seconds'
            WHERE id=@id AND lease_id=@lease
            """);
        command.Parameters.AddWithValue("id", job.Id);
        command.Parameters.AddWithValue("lease", job.Lease);
        command.Parameters.AddWithValue("state", result is not null ? "ready" : retry ? "queued" : "failed");
        command.Parameters.AddWithValue("result", NpgsqlDbType.Jsonb, result is null ? DBNull.Value : JsonSerializer.Serialize(result, Json));
        command.Parameters.AddWithValue("error", NpgsqlDbType.Text, (object?)error ?? DBNull.Value);
        await command.ExecuteNonQueryAsync(ct);
    }
}
