using System.Security.Cryptography;
using Npgsql;

static class PortalFeedback
{
    private sealed record PublicationResult(Guid PropertyId, DateTimeOffset ProcessedAt, string Status, string? Detail);

    public static void Map(WebApplication app, RouteGroupBuilder olx)
    {
        olx.MapPost("/retorno/chave", async (NpgsqlDataSource db, TenantContext tenant, CancellationToken ct) =>
        {
            var key = RandomNumberGenerator.GetBytes(32);
            await using var command = db.CreateCommand("UPDATE olx_feeds SET callback_key_hash=@hash WHERE tenant_id=@tenant");
            command.Parameters.AddWithValue("tenant", tenant.Id);
            command.Parameters.AddWithValue("hash", SHA256.HashData(key));
            if (await command.ExecuteNonQueryAsync(ct) == 0)
                return Results.Conflict("Salve a configuração do feed primeiro.");
            return Results.Ok(new { key = Convert.ToHexString(key) });
        });
        olx.MapDelete("/retorno/chave", async (NpgsqlDataSource db, TenantContext tenant, CancellationToken ct) =>
        {
            await using var command = db.CreateCommand("UPDATE olx_feeds SET callback_key_hash=NULL WHERE tenant_id=@tenant");
            command.Parameters.AddWithValue("tenant", tenant.Id);
            await command.ExecuteNonQueryAsync(ct);
            return Results.NoContent();
        });
        app.MapPost("/integracoes/olx/retorno", Receive).RequireRateLimiting("portal-feedback");
    }

    private static async Task<IResult> Receive(HttpRequest request, PublicationResult result,
        NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        var authorization = request.Headers.Authorization.ToString();
        if (!authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ||
            authorization.Length != 71 || !authorization[7..].All(Uri.IsHexDigit))
            return Results.Unauthorized();
        var hash = SHA256.HashData(Convert.FromHexString(authorization.AsSpan(7)));
        await using var connection = await db.OpenConnectionAsync(ct);
        await using var transaction = await connection.BeginTransactionAsync(ct);
        await using var access = new NpgsqlCommand("""
            SELECT callback_key_hash FROM olx_feeds WHERE tenant_id=@tenant FOR SHARE
            """, connection, transaction);
        access.Parameters.AddWithValue("tenant", tenant.Id);
        if (await access.ExecuteScalarAsync(ct) is not byte[] expected ||
            !CryptographicOperations.FixedTimeEquals(hash, expected))
            return Results.Unauthorized();

        if (result.PropertyId == Guid.Empty || result.ProcessedAt == default ||
            result.ProcessedAt > DateTimeOffset.UtcNow.AddMinutes(5) ||
            result.Status is not ("published" or "rejected" or "removed") ||
            result.Detail is { Length: > 500 } || result.Detail?.Any(char.IsControl) == true)
            return Results.BadRequest("Informe o anúncio, data, resultado e detalhe válido.");
        await using var update = new NpgsqlCommand("""
            UPDATE olx_listings SET result_at=@at, result_status=@status, result_detail=@detail
            WHERE tenant_id=@tenant AND property_id=@property AND submitted_at<=@at
              AND (result_at IS NULL OR result_at<@at)
            """, connection, transaction);
        update.Parameters.AddWithValue("tenant", tenant.Id);
        update.Parameters.AddWithValue("property", result.PropertyId);
        update.Parameters.AddWithValue("at", result.ProcessedAt.UtcDateTime);
        update.Parameters.AddWithValue("status", result.Status);
        update.Parameters.AddWithValue("detail", NpgsqlTypes.NpgsqlDbType.Text, (object?)result.Detail?.Trim() ?? DBNull.Value);
        await update.ExecuteNonQueryAsync(ct);
        await transaction.CommitAsync(ct);
        return Results.NoContent();
    }
}
