using System.Security.Cryptography;
using System.Text.Json;
using Npgsql;
using NpgsqlTypes;

sealed class CatalogSync(NpgsqlDataSource db, ILogger<CatalogSync> logger) : BackgroundService
{
    private sealed record Settings(string? Name, string? Kind, int Minutes, bool Enabled);
    private sealed record Listing(string Code, string Title, string Kind, string District, string City,
        decimal Price, int Bedrooms, decimal Size)
    {
        public PropertyInput Draft(string source) =>
            new(Code, source, Title, Kind, District, City, Price, Bedrooms, Size, "Rascunho", null, 0);
    }
    private sealed record Snapshot(long Revision, Listing[] Properties);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static void Map(WebApplication app, RouteGroupBuilder admin)
    {
        var routes = admin.MapGroup("/integracoes/sincronizacao")
            .RequireAuthorization(policy => policy.RequireRole("Administrador"));
        routes.MapGet("", List);
        routes.MapPost("", Create);
        routes.MapPut("/{id:guid}", Configure);
        routes.MapPost("/{id:guid}/chave", Rotate);
        routes.MapDelete("/{id:guid}/chave", Revoke);
        routes.MapPost("/{id:guid}/executar", RunNow);
        routes.MapPost("/{id:guid}/simular", Simulate);
        app.MapPost("/integracoes/sincronizacao/{id:guid}/lotes", Receive).RequireRateLimiting("portal-feedback");
    }

    private static async Task<IResult> List(NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        await using var cmd = db.CreateCommand("""
            SELECT id,name,kind,minutes,enabled,token_hash IS NOT NULL,revision,applied_revision,attempts,
                   result,finished_at,due_at FROM catalog_sync_sources WHERE tenant_id=@tenant ORDER BY name
            """);
        cmd.Parameters.AddWithValue("tenant", tenant.Id);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var items = new List<object>();
        while (await reader.ReadAsync(ct))
            items.Add(new { id = reader.GetGuid(0), name = reader.GetString(1), kind = reader.GetString(2),
                minutes = reader.GetInt32(3), enabled = reader.GetBoolean(4), keyed = reader.GetBoolean(5),
                revision = reader.GetInt64(6), appliedRevision = reader.GetInt64(7), attempts = reader.GetInt32(8),
                result = reader.IsDBNull(9) ? (JsonElement?)null : JsonSerializer.Deserialize<JsonElement>(reader.GetString(9)),
                finishedAt = reader.IsDBNull(10) ? (DateTime?)null : reader.GetDateTime(10), dueAt = reader.GetDateTime(11) });
        return Results.Ok(items);
    }

    private static async Task<IResult> Create(Settings input, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        var name = input.Name?.Trim() ?? "";
        if (!PropertyValidation.Required(name, 100) || name.Any(char.IsControl)
            || input.Kind is not ("json" or "demo") || input.Minutes is < 1 or > 1440)
            return Results.BadRequest("Informe uma origem válida, o tipo de conector e um intervalo de 1 a 1.440 minutos.");
        await using var connection = await db.OpenConnectionAsync(ct);
        await using var tx = await connection.BeginTransactionAsync(ct);
        await using var guard = new NpgsqlCommand("SELECT id FROM saas_tenants WHERE id=@tenant FOR UPDATE", connection, tx);
        guard.Parameters.AddWithValue("tenant", tenant.Id);
        await guard.ExecuteScalarAsync(ct);
        var id = Guid.NewGuid();
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO catalog_sync_sources (id,tenant_id,name,kind,minutes,enabled)
            SELECT @id,@tenant,@name,@kind,@minutes,@enabled
            WHERE (SELECT count(*) FROM catalog_sync_sources WHERE tenant_id=@tenant)<20
            ON CONFLICT DO NOTHING
            """, connection, tx);
        Scope(cmd, tenant.Id, id);
        cmd.Parameters.AddWithValue("name", name);
        cmd.Parameters.AddWithValue("kind", input.Kind);
        cmd.Parameters.AddWithValue("minutes", input.Minutes);
        cmd.Parameters.AddWithValue("enabled", input.Enabled);
        if (await cmd.ExecuteNonQueryAsync(ct) == 0)
            return Results.Conflict("A origem já existe ou a imobiliária atingiu o limite de 20 conectores.");
        await tx.CommitAsync(ct);
        return Results.Created($"/api/admin/integracoes/sincronizacao/{id}", new { id });
    }

    private static async Task<IResult> Configure(Guid id, Settings input, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        if (input.Minutes is < 1 or > 1440) return Results.BadRequest("Intervalo inválido.");
        await using var cmd = db.CreateCommand("""
            UPDATE catalog_sync_sources SET enabled=@enabled, minutes=@minutes,
                due_at=now()+make_interval(mins=>@minutes)
            WHERE id=@id AND tenant_id=@tenant
            """);
        Scope(cmd, tenant.Id, id);
        cmd.Parameters.AddWithValue("enabled", input.Enabled);
        cmd.Parameters.AddWithValue("minutes", input.Minutes);
        return await cmd.ExecuteNonQueryAsync(ct) == 1 ? Results.NoContent() : Results.NotFound();
    }

    private static async Task<IResult> Rotate(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        var key = RandomNumberGenerator.GetBytes(32);
        await using var cmd = db.CreateCommand("""
            UPDATE catalog_sync_sources SET token_hash=@hash WHERE id=@id AND tenant_id=@tenant AND kind='json'
            """);
        Scope(cmd, tenant.Id, id);
        cmd.Parameters.AddWithValue("hash", SHA256.HashData(key));
        return await cmd.ExecuteNonQueryAsync(ct) == 1 ? Results.Ok(new { key = Convert.ToHexString(key) }) : Results.NotFound();
    }

    private static async Task<IResult> Revoke(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        await using var cmd = db.CreateCommand("""
            UPDATE catalog_sync_sources SET token_hash=NULL WHERE id=@id AND tenant_id=@tenant AND kind='json'
            """);
        Scope(cmd, tenant.Id, id);
        return await cmd.ExecuteNonQueryAsync(ct) == 1 ? Results.NoContent() : Results.NotFound();
    }

    private static async Task<IResult> RunNow(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        await using var cmd = db.CreateCommand("""
            UPDATE catalog_sync_sources SET due_at=now(),attempts=0
            WHERE id=@id AND tenant_id=@tenant AND enabled AND revision>applied_revision
            """);
        Scope(cmd, tenant.Id, id);
        return await cmd.ExecuteNonQueryAsync(ct) == 1 ? Results.NoContent() :
            Results.Conflict("Ative o conector e envie um lote pendente.");
    }

    private static async Task<IResult> Simulate(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        var fixture = new Listing("SIM-101", "Apartamento de demonstração", "Apartamento", "Centro", "Cotia", 450000, 2, 72);
        await using var cmd = db.CreateCommand("""
            UPDATE catalog_sync_sources SET revision=revision+1, payload=jsonb_set(@payload,'{0,price}',
                to_jsonb(450000 + (revision % 100) * 1000)), attempts=0,
                due_at=CASE WHEN revision>applied_revision AND attempts<3 THEN due_at ELSE now()+make_interval(mins=>minutes) END
            WHERE id=@id AND tenant_id=@tenant AND kind='demo' AND enabled
            """);
        Scope(cmd, tenant.Id, id);
        cmd.Parameters.AddWithValue("payload", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(new[] { fixture }, Json));
        return await cmd.ExecuteNonQueryAsync(ct) == 1 ? Results.Accepted() : Results.NotFound();
    }

    private static async Task<IResult> Receive(Guid id, HttpRequest request, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        var authorization = request.Headers.Authorization.ToString();
        if (authorization.Length != 71 || !authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ||
            !authorization[7..].All(Uri.IsHexDigit)) return Results.Unauthorized();

        // The endpoint accepts inbound data only. Bound request size including chunked uploads.
        if (request.HttpContext.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
            limit.MaxRequestBodySize = 512_000;
        if (request.ContentLength > 512_000) return Results.StatusCode(413);
        if (!request.HasJsonContentType()) return Results.StatusCode(415);

        var hash = SHA256.HashData(Convert.FromHexString(authorization[7..]));
        await using var access = db.CreateCommand("""
            SELECT token_hash FROM catalog_sync_sources WHERE id=@id AND tenant_id=@tenant AND enabled AND kind='json'
            """);
        Scope(access, tenant.Id, id);
        if (await access.ExecuteScalarAsync(ct) is not byte[] expected ||
            !CryptographicOperations.FixedTimeEquals(hash, expected)) return Results.Unauthorized();

        Snapshot? snapshot;
        try { snapshot = await request.ReadFromJsonAsync<Snapshot>(Json, ct); }
        catch (JsonException) { return Results.BadRequest("JSON do lote inválido."); }
        catch (BadHttpRequestException error) { return Results.StatusCode(error.StatusCode); }
        if (snapshot?.Revision is null or <= 0 or > 9_007_199_254_740_991 || snapshot.Properties is not { Length: <= 500 } ||
            snapshot.Properties.Any(item => item is null || PropertyValidation.Validate(item.Draft("Sincronização")) is not null ||
                new[] {item.Code,item.Title,item.Kind,item.City,item.District}.Any(value => value.Any(char.IsControl)) ||
                decimal.Round(item.Price,2) != item.Price || decimal.Round(item.Size,2) != item.Size) ||
            snapshot.Properties.Select(item => item.Code.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).Count() != snapshot.Properties.Length)
            return Results.BadRequest("Informe uma revisão positiva e até 500 imóveis válidos, com códigos únicos.");

        var items = snapshot.Properties.Select(p => p with { Code = p.Code.Trim(), Title = p.Title.Trim(),
            Kind = p.Kind.Trim(), City = p.City.Trim(), District = p.District.Trim() })
            .OrderBy(p => p.Code, StringComparer.OrdinalIgnoreCase).ToArray();
        await using var command = db.CreateCommand("""
            WITH locked AS (
                SELECT id, revision, payload FROM catalog_sync_sources
                WHERE id=@id AND tenant_id=@tenant AND enabled AND token_hash=@hash FOR UPDATE
            ), accepted AS (
                UPDATE catalog_sync_sources s SET revision=@revision,payload=@payload,attempts=0,
                    due_at=CASE WHEN s.revision>s.applied_revision AND s.attempts<3 THEN s.due_at
                        ELSE now()+make_interval(mins=>s.minutes) END
                FROM locked l WHERE s.id=l.id AND l.revision<@revision RETURNING s.id
            )
            SELECT CASE WHEN EXISTS(SELECT 1 FROM accepted) THEN 202
                WHEN NOT EXISTS(SELECT 1 FROM locked) THEN 401
                WHEN EXISTS(SELECT 1 FROM locked WHERE revision=@revision AND payload=@payload) THEN 204 ELSE 409 END
            """);
        Scope(command, tenant.Id, id);
        command.Parameters.AddWithValue("hash", hash);
        command.Parameters.AddWithValue("revision", snapshot.Revision);
        command.Parameters.AddWithValue("payload", NpgsqlDbType.Jsonb, JsonSerializer.Serialize(items, Json));
        var status = (int)(await command.ExecuteScalarAsync(ct))!;
        return status == 409 ? Results.Conflict("A revisão é anterior ou já foi registrada com outro conteúdo.") : Results.StatusCode(status);
    }

    private static void Scope(NpgsqlCommand cmd, Guid tenant, Guid id)
    {
        cmd.Parameters.AddWithValue("tenant", tenant);
        cmd.Parameters.AddWithValue("id", id);
    }

    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (await Process(ct)) continue;
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { return; }
            catch (Exception error) { logger.LogError(error, "Falha no agendamento da sincronização de catálogo"); }
            await Task.Delay(TimeSpan.FromSeconds(3), ct);
        }
    }

    private async Task<bool> Process(CancellationToken ct)
    {
        await using var conn = await db.OpenConnectionAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        await using var next = new NpgsqlCommand("""
            SELECT s.id,s.tenant_id,s.name,s.revision,s.payload FROM catalog_sync_sources s
            JOIN saas_tenants t ON t.id=s.tenant_id AND t.status='active'
            WHERE s.enabled AND s.revision>s.applied_revision AND s.attempts<3 AND s.due_at<=now()
            ORDER BY s.due_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED
            """, conn, tx);
        Guid id, tenant;
        string source;
        long revision;
        Listing[] items;
        await using (var reader = await next.ExecuteReaderAsync(ct))
        {
            if (!await reader.ReadAsync(ct)) return false;
            id = reader.GetGuid(0);
            tenant = reader.GetGuid(1);
            source = reader.GetString(2);
            revision = reader.GetInt64(3);
            items = JsonSerializer.Deserialize<Listing[]>(reader.GetString(4), Json)!;
        }
        await tx.SaveAsync("catalog_batch", ct);
        try
        {
            await Reconcile(conn, tx, id, tenant, source, revision, items, ct);
        }
        catch (PostgresException error)
        {
            await tx.RollbackAsync("catalog_batch", ct);
            await using var retry = new NpgsqlCommand("""
                UPDATE catalog_sync_sources SET attempts=attempts+1,due_at=now()+interval '30 seconds'
                WHERE id=@id
                """, conn, tx);
            retry.Parameters.AddWithValue("id", id);
            await retry.ExecuteNonQueryAsync(ct);
            logger.LogWarning("Sincronização {Source} revisão {Revision}: erro PostgreSQL {Code}", id, revision, error.SqlState);
        }
        await tx.CommitAsync(ct);
        return true;
    }

    private static async Task Reconcile(NpgsqlConnection conn, NpgsqlTransaction tx, Guid id, Guid tenant,
        string source, long revision, Listing[] items, CancellationToken ct)
    {
        var created = 0;
        var updated = 0;
        var unchanged = 0;
        var conflicts = new List<string>();
        foreach (var property in items)
        {
            var code = property.Code.ToLowerInvariant();
            var json = JsonSerializer.Serialize(property, Json);
            await using var find = new NpgsqlCommand("""
                SELECT p.id,b.fields,b.property_id=p.id AND lower(p.source)=lower(@source),
                    jsonb_build_object('code',p.code,'title',p.title,'kind',p.kind,'district',p.district,
                        'city',p.city,'price',p.price,'bedrooms',p.bedrooms,'size',p.size)
                FROM properties p LEFT JOIN catalog_sync_baseline b ON b.source_id=@sourceId AND b.code=@key
                WHERE p.tenant_id=@tenant AND (p.id=b.property_id OR
                    (lower(p.source)=lower(@source) AND lower(p.code)=lower(@code)))
                ORDER BY (p.id=b.property_id) DESC NULLS LAST LIMIT 1 FOR UPDATE OF p
                """, conn, tx);
            find.Parameters.AddWithValue("tenant", tenant);
            find.Parameters.AddWithValue("source", source);
            find.Parameters.AddWithValue("sourceId", id);
            find.Parameters.AddWithValue("key", code);
            find.Parameters.AddWithValue("code", property.Code);
            Guid propertyId;
            bool exists, owned = false;
            Listing? baseline = null, local = null;
            await using (var row = await find.ExecuteReaderAsync(ct))
            {
                exists = await row.ReadAsync(ct);
                propertyId = exists ? row.GetGuid(0) : Guid.NewGuid();
                if (exists)
                {
                    owned = !row.IsDBNull(2) && row.GetBoolean(2);
                    if (owned) baseline = JsonSerializer.Deserialize<Listing>(row.GetString(1), Json);
                    local = JsonSerializer.Deserialize<Listing>(row.GetString(3), Json);
                }
            }
            if (exists && (!owned || (local != baseline && local != property)))
            {
                conflicts.Add(property.Code);
                continue;
            }
            if (!exists)
            {
                await PropertyStore.Save(propertyId, property.Draft(source), true, conn, tx, ct, tenant);
                created++;
            }
            else if (local != property)
            {
                await using var update = new NpgsqlCommand("""
                    UPDATE properties SET code=@code,title=@title,kind=@kind,district=@district,city=@city,
                        price=@price,bedrooms=@bedrooms,size=@size,version=version+1
                    WHERE id=@property AND tenant_id=@tenant
                    """, conn, tx);
                update.Parameters.AddWithValue("property", propertyId);
                update.Parameters.AddWithValue("tenant", tenant);
                update.Parameters.AddWithValue("code", property.Code);
                update.Parameters.AddWithValue("title", property.Title);
                update.Parameters.AddWithValue("kind", property.Kind);
                update.Parameters.AddWithValue("district", property.District);
                update.Parameters.AddWithValue("city", property.City);
                update.Parameters.AddWithValue("price", property.Price);
                update.Parameters.AddWithValue("bedrooms", property.Bedrooms);
                update.Parameters.AddWithValue("size", property.Size);
                await update.ExecuteNonQueryAsync(ct);
                updated++;
            }
            else unchanged++;

            await using var save = new NpgsqlCommand("""
                INSERT INTO catalog_sync_baseline(source_id,code,property_id,fields) VALUES(@id,@code,@property,@fields)
                ON CONFLICT (source_id,code) DO UPDATE SET property_id=EXCLUDED.property_id,fields=EXCLUDED.fields
                """, conn, tx);
            save.Parameters.AddWithValue("id", id);
            save.Parameters.AddWithValue("code", code);
            save.Parameters.AddWithValue("property", propertyId);
            save.Parameters.AddWithValue("fields", NpgsqlDbType.Jsonb, json);
            await save.ExecuteNonQueryAsync(ct);
        }

        await using var missing = new NpgsqlCommand("""
            SELECT count(*)::int FROM catalog_sync_baseline WHERE source_id=@id AND NOT (code=ANY(@codes))
            """, conn, tx);
        missing.Parameters.AddWithValue("id", id);
        missing.Parameters.AddWithValue("codes", items.Select(item=>item.Code.ToLowerInvariant()).ToArray());
        var absent = (int)(await missing.ExecuteScalarAsync(ct))!;
        await using var finish = new NpgsqlCommand("""
            UPDATE catalog_sync_sources SET applied_revision=@revision,attempts=0,finished_at=now(),result=@result
            WHERE id=@id
            """, conn, tx);
        finish.Parameters.AddWithValue("id", id);
        finish.Parameters.AddWithValue("revision", revision);
        finish.Parameters.AddWithValue("result", NpgsqlDbType.Jsonb,
            JsonSerializer.Serialize(new { created, updated, unchanged, absent, conflicts }, Json));
        await finish.ExecuteNonQueryAsync(ct);
    }
}
