using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;

static class WhatsAppCloud
{
    private sealed record Settings(string PhoneId, string GraphVersion, string TemplateName, string TemplateLanguage,
        bool Enabled, string? AppSecret, string? AccessToken, string? VerifyToken);
    private sealed record Secrets(string AppSecret, string AccessToken, string VerifyToken);
    private sealed record Account(string PhoneId, string Version, string Template, string Language, bool Enabled, string Protected);
    private sealed record SendRequest(Guid RequestId);

    public static void Map(WebApplication app, RouteGroupBuilder admin)
    {
        var settings = admin.MapGroup("/integracoes/whatsapp")
            .RequireAuthorization(policy => policy.RequireRole("Administrador"));
        settings.MapGet("", async (NpgsqlDataSource db, TenantContext tenant, CancellationToken ct) =>
        {
            var account = await GetAccount(db, tenant.Id, ct);
            return Results.Ok(account is null ? null : new { phoneId = account.PhoneId, graphVersion = account.Version,
                templateName = account.Template, templateLanguage = account.Language, account.Enabled });
        });
        settings.MapPut("", Configure);
        admin.MapGet("/crm/leads/{id:guid}/whatsapp", ReadMessages);
        admin.MapPost("/crm/leads/{id:guid}/whatsapp", Send);
        app.MapGet("/integracoes/whatsapp/webhook", Verify).RequireRateLimiting("portal-feedback");
        app.MapPost("/integracoes/whatsapp/webhook", Receive).RequireRateLimiting("portal-feedback");
    }

    private static IDataProtector Protector(IDataProtectionProvider provider, Guid tenant) =>
        provider.CreateProtector("WhatsApp.Cloud", tenant.ToString("N"));

    private static async Task<Account?> GetAccount(NpgsqlDataSource db, Guid tenant, CancellationToken ct)
    {
        await using var cmd = db.CreateCommand("""
            SELECT phone_id,graph_version,template_name,template_language,enabled,secrets
            FROM whatsapp_accounts WHERE tenant_id=@tenant
            """);
        cmd.Parameters.AddWithValue("tenant", tenant);
        await using var row = await cmd.ExecuteReaderAsync(ct);
        return await row.ReadAsync(ct) ? new(row.GetString(0),row.GetString(1),row.GetString(2),
            row.GetString(3),row.GetBoolean(4),row.GetString(5)) : null;
    }

    private static async Task<IResult> Configure(Settings input, NpgsqlDataSource db, TenantContext tenant,
        IDataProtectionProvider provider, CancellationToken ct)
    {
        if (input.PhoneId is not { Length: >= 6 and <= 30 } || !input.PhoneId.All(char.IsAsciiDigit) ||
            input.GraphVersion is not { Length: >= 4 and <= 8 } || !System.Text.RegularExpressions.Regex.IsMatch(input.GraphVersion, @"\Av[0-9]{1,3}\.[0-9]{1,2}\z") ||
            input.TemplateName is not { Length: >= 1 and <= 100 } ||
            !input.TemplateName.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c == '_') ||
            input.TemplateLanguage is not { Length: >= 2 and <= 8 } ||
            !System.Text.RegularExpressions.Regex.IsMatch(input.TemplateLanguage, @"\A[a-z]{2,3}(_[A-Z]{2})?\z"))
            return Results.BadRequest("Confira o ID do telefone, a versão da API e o modelo aprovado.");

        var protector = Protector(provider, tenant.Id);
        var existing = await GetAccount(db, tenant.Id, ct);
        var secrets = existing is null ? null : JsonSerializer.Deserialize<Secrets>(protector.Unprotect(existing.Protected));
        var secret = input.AppSecret ?? secrets?.AppSecret;
        var access = input.AccessToken ?? secrets?.AccessToken;
        var verification = input.VerifyToken ?? secrets?.VerifyToken;
        if (secret is not { Length: >= 16 and <= 256 } || access is not { Length: >= 16 and <= 4096 } ||
            verification is not { Length: >= 16 and <= 256 } || new[] { secret,access,verification }.Any(s=>s.Any(char.IsWhiteSpace)))
            return Results.BadRequest("Informe o segredo do app, o token de acesso e o token de verificação.");

        await using var cmd = db.CreateCommand("""
            INSERT INTO whatsapp_accounts(tenant_id,phone_id,graph_version,template_name,template_language,secrets,enabled)
            VALUES(@tenant,@phone,@version,@template,@language,@secrets,@enabled)
            ON CONFLICT (tenant_id) DO UPDATE SET phone_id=EXCLUDED.phone_id,graph_version=EXCLUDED.graph_version,
                template_name=EXCLUDED.template_name,template_language=EXCLUDED.template_language,
                secrets=EXCLUDED.secrets,enabled=EXCLUDED.enabled
            """);
        cmd.Parameters.AddWithValue("tenant", tenant.Id);
        cmd.Parameters.AddWithValue("phone", input.PhoneId);
        cmd.Parameters.AddWithValue("version", input.GraphVersion);
        cmd.Parameters.AddWithValue("template", input.TemplateName);
        cmd.Parameters.AddWithValue("language", input.TemplateLanguage);
        cmd.Parameters.AddWithValue("secrets", protector.Protect(JsonSerializer.Serialize(new Secrets(secret,access,verification))));
        cmd.Parameters.AddWithValue("enabled", input.Enabled);
        try { await cmd.ExecuteNonQueryAsync(ct); }
        catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.UniqueViolation)
        { return Results.Conflict("Esse número já está associado a uma imobiliária."); }
        return Results.NoContent();
    }

    private static async Task<IResult> Verify(HttpRequest request, NpgsqlDataSource db, TenantContext tenant,
        IDataProtectionProvider provider, CancellationToken ct)
    {
        var account = await GetAccount(db,tenant.Id,ct);
        if (account is not { Enabled: true } || request.Query["hub.mode"] != "subscribe") return Results.NotFound();
        var secrets = JsonSerializer.Deserialize<Secrets>(Protector(provider,tenant.Id).Unprotect(account.Protected))!;
        var supplied = Encoding.UTF8.GetBytes(request.Query["hub.verify_token"].ToString());
        if (!CryptographicOperations.FixedTimeEquals(supplied,Encoding.UTF8.GetBytes(secrets.VerifyToken)))
            return Results.Unauthorized();
        var challenge = request.Query["hub.challenge"].ToString();
        return challenge.Length is > 0 and <= 128 ? Results.Text(challenge) : Results.BadRequest();
    }

    private static async Task<IResult> Receive(HttpRequest request, NpgsqlDataSource db, TenantContext tenant,
        IDataProtectionProvider provider, CancellationToken ct)
    {
        var account = await GetAccount(db,tenant.Id,ct);
        if (account is not { Enabled: true }) return Results.NotFound();
        var signature = request.Headers["X-Hub-Signature-256"].ToString();
        if (signature.Length != 71 || !signature.StartsWith("sha256=",StringComparison.Ordinal) ||
            !signature[7..].All(Uri.IsHexDigit)) return Results.Unauthorized();
        if (request.HttpContext.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>() is { IsReadOnly:false } limit)
            limit.MaxRequestBodySize = 512_000;
        if (request.ContentLength > 512_000) return Results.StatusCode(413);
        using var bytes = new MemoryStream();
        try { await request.Body.CopyToAsync(bytes,ct); }
        catch (BadHttpRequestException error) { return Results.StatusCode(error.StatusCode); }
        var secrets = JsonSerializer.Deserialize<Secrets>(Protector(provider,tenant.Id).Unprotect(account.Protected))!;
        if (!CryptographicOperations.FixedTimeEquals(Convert.FromHexString(signature[7..]),
                HMACSHA256.HashData(Encoding.UTF8.GetBytes(secrets.AppSecret),bytes.GetBuffer().AsSpan(0,(int)bytes.Length))))
            return Results.Unauthorized();
        using var document = Parse(bytes);
        if (document is null) return Results.BadRequest();
        if (Text(document.RootElement,"object") != "whatsapp_business_account") return Results.Ok();
        await using var conn = await db.OpenConnectionAsync(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        await using var guard = new NpgsqlCommand("""
            SELECT tenant_id FROM whatsapp_accounts WHERE tenant_id=@tenant AND enabled
                AND phone_id=@phone AND secrets=@secrets FOR UPDATE
            """,conn,tx);
        guard.Parameters.AddWithValue("tenant",tenant.Id);
        guard.Parameters.AddWithValue("phone",account.PhoneId);
        guard.Parameters.AddWithValue("secrets",account.Protected);
        if (await guard.ExecuteScalarAsync(ct) is null) return Results.Unauthorized();
        foreach (var change in Items(document.RootElement,"entry").SelectMany(e=>Items(e,"changes")))
        {
            if (Text(change,"field") != "messages" || !Field(change,"value",out var value) ||
                !Field(value,"metadata",out var metadata) || Text(metadata,"phone_number_id") != account.PhoneId)
                continue;
            var contacts = Items(value,"contacts").ToArray();
            foreach (var message in Items(value,"messages"))
            {
                var from = Text(message,"from");
                var id = Text(message,"id");
                if (!ValidPhone(from) || id.Length is < 1 or > 512 || Text(message,"type") != "text" ||
                    !Field(message,"text",out var text)) continue;
                var body = Text(text,"body").Replace("\0","");
                if (string.IsNullOrWhiteSpace(body) || body.Length>4096) continue;
                var matching = contacts.FirstOrDefault(contact=>Text(contact,"wa_id")==from);
                var name = Field(matching,"profile",out var profile) ? Text(profile,"name").Replace("\0","").Trim() : "";
                await StoreInbound(conn,tx,tenant.Id,from,id,name.Length is > 0 and <= 160 ? name : from,body,ct);
            }
            foreach (var report in Items(value,"statuses"))
            {
                var status = Text(report,"status");
                if (status is not ("sent" or "delivered" or "read" or "failed") ||
                    !long.TryParse(Text(report,"timestamp"),out var stamp) || stamp is < 0 or > 253402300799) continue;
                var providerId = Text(report,"id");
                if (providerId.Length is < 1 or > 512) continue;
                var reference = Guid.TryParse(Text(report,"biz_opaque_callback_data"),out var opaque) ? opaque : Guid.Empty;
                await using var update = new NpgsqlCommand("""
                    UPDATE whatsapp_messages SET state=@state,status_at=@at,provider_id=@provider
                    WHERE tenant_id=@tenant AND (provider_id=@provider OR (id=@reference AND provider_id IS NULL))
                      AND direction='out' AND (status_at IS NULL OR status_at<=@at) AND state<>'read'
                      AND (state<>'delivered' OR @state='read')
                    """,conn,tx);
                update.Parameters.AddWithValue("tenant",tenant.Id);
                update.Parameters.AddWithValue("state",status);
                update.Parameters.AddWithValue("at",DateTimeOffset.FromUnixTimeSeconds(stamp).UtcDateTime);
                update.Parameters.AddWithValue("provider",providerId);
                update.Parameters.AddWithValue("reference",reference);
                await update.ExecuteNonQueryAsync(ct);
            }
        }
        await tx.CommitAsync(ct);
        return Results.Ok();
    }

    private static async Task StoreInbound(NpgsqlConnection conn, NpgsqlTransaction tx, Guid tenant,
        string phone, string providerId, string name, string body, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("""
            WITH previous AS (
                SELECT lead_id FROM whatsapp_contacts WHERE tenant_id=@tenant AND phone=@phone
            ), matches AS (
                SELECT id FROM saas_leads WHERE tenant_id=@tenant AND status NOT IN ('won','lost')
                    AND regexp_replace(phone,'[^0-9]','','g')=@phone LIMIT 2
            ), created AS (
                INSERT INTO saas_leads(id,tenant_id,name,phone,status)
                SELECT @lead,@tenant,@name,@phone,'new'
                WHERE NOT EXISTS(SELECT 1 FROM previous) AND (SELECT count(*) FROM matches)<>1
                    AND NOT EXISTS(SELECT 1 FROM whatsapp_messages WHERE tenant_id=@tenant AND provider_id=@provider)
                RETURNING id
            ), assigned AS (
                INSERT INTO whatsapp_contacts(tenant_id,phone,lead_id)
                SELECT @tenant,@phone,id FROM (
                    SELECT id FROM created UNION ALL SELECT id FROM matches WHERE (SELECT count(*) FROM matches)=1
                ) chosen WHERE NOT EXISTS(SELECT 1 FROM previous)
                ON CONFLICT DO NOTHING RETURNING lead_id
            ), received AS (
                INSERT INTO whatsapp_messages(id,tenant_id,lead_id,provider_id,direction,state,body)
                SELECT @message,@tenant,lead_id,@provider,'in','received',@body
                FROM (SELECT lead_id FROM previous UNION ALL SELECT lead_id FROM assigned) link
                ON CONFLICT (tenant_id,provider_id) DO NOTHING RETURNING lead_id
            )
            UPDATE saas_leads SET updated_at=now()
            WHERE tenant_id=@tenant AND id IN (SELECT lead_id FROM received)
            """,conn,tx);
        cmd.Parameters.AddWithValue("tenant",tenant);
        cmd.Parameters.AddWithValue("lead",Guid.NewGuid());
        cmd.Parameters.AddWithValue("message",Guid.NewGuid());
        cmd.Parameters.AddWithValue("phone",phone);
        cmd.Parameters.AddWithValue("provider",providerId);
        cmd.Parameters.AddWithValue("name",name);
        cmd.Parameters.AddWithValue("body",body);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static async Task<IResult> ReadMessages(Guid id, NpgsqlDataSource db, TenantContext tenant, CancellationToken ct)
    {
        var account = await GetAccount(db,tenant.Id,ct);
        await using var cmd = db.CreateCommand("""
            SELECT id,direction,CASE WHEN state='sending' AND created_at<now()-interval '1 minute' THEN 'unknown'
                ELSE state END,body,created_at FROM whatsapp_messages
            WHERE tenant_id=@tenant AND lead_id=@lead ORDER BY created_at DESC LIMIT 50
            """);
        cmd.Parameters.AddWithValue("tenant",tenant.Id);
        cmd.Parameters.AddWithValue("lead",id);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var messages = new List<object>();
        while (await reader.ReadAsync(ct))
            messages.Add(new { id = reader.GetGuid(0), direction = reader.GetString(1), state = reader.GetString(2),
                body = reader.GetString(3), createdAt = reader.GetDateTime(4) });
        return Results.Ok(new { enabled = account is { Enabled:true }, template = account?.Template, messages });
    }

    private static async Task<IResult> Send(Guid id, SendRequest input, NpgsqlDataSource db, TenantContext tenant,
        IDataProtectionProvider provider, IHttpClientFactory clients, IConfiguration configuration,
        IWebHostEnvironment environment, CancellationToken ct)
    {
        var account = await GetAccount(db,tenant.Id,ct);
        if (account is not { Enabled:true } || input.RequestId == Guid.Empty)
            return Results.Conflict("Ative o WhatsApp Cloud e confirme o envio do modelo.");
        var secrets = JsonSerializer.Deserialize<Secrets>(Protector(provider,tenant.Id).Unprotect(account.Protected))!;
        await using var cmd = db.CreateCommand("""
            WITH lead AS (
                SELECT l.id,COALESCE(c.phone, CASE WHEN trim(l.phone) LIKE '+%' THEN regexp_replace(l.phone,'[^0-9]','','g') END) AS phone
                FROM saas_leads l LEFT JOIN LATERAL (
                    SELECT phone FROM whatsapp_contacts WHERE tenant_id=l.tenant_id AND lead_id=l.id AND phone=regexp_replace(l.phone,'[^0-9]','','g') LIMIT 1
                ) c ON true WHERE l.tenant_id=@tenant AND l.id=@lead
            ), attempt AS (
                INSERT INTO whatsapp_messages(id,tenant_id,lead_id,direction,state,body)
                SELECT @id,@tenant,id,'out','sending',@template FROM lead WHERE length(phone) BETWEEN 10 AND 15
                ON CONFLICT (tenant_id,id) DO NOTHING RETURNING lead_id
            ) SELECT phone FROM lead JOIN attempt ON attempt.lead_id=lead.id
            """);
        cmd.Parameters.AddWithValue("tenant",tenant.Id);
        cmd.Parameters.AddWithValue("lead",id);
        cmd.Parameters.AddWithValue("id",input.RequestId);
        cmd.Parameters.AddWithValue("template",account.Template);
        if (await cmd.ExecuteScalarAsync(ct) is not string phone)
            return Results.Conflict("Informe o telefone com +, código do país e DDD. Se o envio já foi solicitado, consulte o histórico.");

        var graph = new Uri("https://graph.facebook.com/");
        if (environment.IsDevelopment() && Uri.TryCreate(configuration["WhatsApp:TestGraphOrigin"],UriKind.Absolute,out var test)
            && test.IsLoopback && test.Scheme == "http") graph = test;
        var url = new Uri(graph,account.Version+"/"+account.PhoneId+"/messages");
        using var request = new HttpRequestMessage(HttpMethod.Post,url);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer",secrets.AccessToken);
        request.Content = JsonContent.Create(new { messaging_product="whatsapp",to=phone,type="template",biz_opaque_callback_data=input.RequestId.ToString(),
            template=new { name=account.Template,language=new { code=account.Language } } });
        string? providerId = null;
        var state = "unknown";
        try
        {
            using var client = clients.CreateClient("whatsapp-cloud");
            using var response = await client.SendAsync(request,CancellationToken.None);
            if (response.IsSuccessStatusCode)
            {
                using var body = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync());
                var message = Items(body.RootElement,"messages").FirstOrDefault();
                providerId = Text(message,"id");
                if (providerId.Length is >= 1 and <= 512) state = "accepted";
                else providerId = null;
            }
            else if ((int)response.StatusCode is >= 400 and < 500) state = "failed";
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or JsonException) { }

        await using var finish = db.CreateCommand("""
            UPDATE whatsapp_messages SET state=@state,provider_id=@provider WHERE tenant_id=@tenant AND id=@id AND state='sending'
            """);
        finish.Parameters.AddWithValue("tenant",tenant.Id);
        finish.Parameters.AddWithValue("id",input.RequestId);
        finish.Parameters.AddWithValue("state",state);
        finish.Parameters.AddWithValue("provider",NpgsqlTypes.NpgsqlDbType.Text,(object?)providerId ?? DBNull.Value);
        await finish.ExecuteNonQueryAsync(CancellationToken.None);
        return Results.Ok(new { state });
    }

    private static bool ValidPhone(string value) => value.Length is >= 10 and <= 15 && value.All(char.IsAsciiDigit);
    private static JsonDocument? Parse(MemoryStream bytes)
    {
        try { return JsonDocument.Parse(bytes.GetBuffer().AsMemory(0,(int)bytes.Length)); }
        catch (JsonException) { return null; }
    }
    private static bool Field(JsonElement element,string name,out JsonElement child)
    {
        child=default;
        return element.ValueKind==JsonValueKind.Object && element.TryGetProperty(name,out child);
    }
    private static string Text(JsonElement element,string name) =>
        Field(element,name,out var child) && child.ValueKind==JsonValueKind.String ? child.GetString()! : "";
    private static IEnumerable<JsonElement> Items(JsonElement element,string name) =>
        Field(element,name,out var child) && child.ValueKind==JsonValueKind.Array ? child.EnumerateArray() : [];
}
