using System.Diagnostics;

record PdfReading(string[] Pages, int[] PendingPages, string?[] PageMethods);

sealed class PdfReadException(string message, int status = 400) : Exception(message)
{
    public int Status { get; } = status;
}

static class PdfImportEndpoints
{
    private const int MaxFileBytes = 8_000_000;
    private const int MaxTextChars = 500_000;
    private const int MaxPages = 100;
    private const int MaxOcrPages = 20;
    private static readonly SemaphoreSlim OcrSlots = new(1);

    public static void Map(RouteGroupBuilder admin)
    {
        admin.MapPost("/importacoes/pdf/extrair", Extract).TrackImportFailure("Extração de texto ou OCR");
    }

    private static async Task<IResult> Extract(HttpRequest request, CancellationToken cancellationToken)
    {
        try
        {
            var file = await ReadUpload(request, cancellationToken);
            return Results.Ok(await ReadPdf(file.Bytes, cancellationToken));
        }
        catch (PdfReadException error)
        {
            return error.Status == 400 ? Results.BadRequest(error.Message) :
                Results.Problem(error.Message, statusCode: error.Status);
        }
    }

    internal static async Task<(string Filename, byte[] Bytes)> ReadUpload(HttpRequest request, CancellationToken ct)
    {
        const string sizeError = "Selecione um PDF de até 8 MB.";
        if (!request.HasFormContentType || request.ContentLength > MaxFileBytes + 65536)
            throw new PdfReadException(sizeError);

        IFormCollection form;
        try { form = await request.ReadFormAsync(ct); }
        catch (InvalidDataException) { throw new PdfReadException(sizeError); }
        var file = form.Files.Count == 1 ? form.Files.GetFile("file") : null;
        var filename = Path.GetFileName(file?.FileName) ?? "";
        if (file is null || file.Length is < 5 or > MaxFileBytes || filename.Length > 255 ||
            !string.Equals(Path.GetExtension(filename), ".pdf", StringComparison.OrdinalIgnoreCase))
            throw new PdfReadException(sizeError);

        var bytes = new byte[(int)file.Length];
        await using var input = file.OpenReadStream();
        await input.ReadExactlyAsync(bytes, ct);
        if (!bytes.AsSpan(0, 5).SequenceEqual("%PDF-"u8))
            throw new PdfReadException("O arquivo selecionado não é um PDF válido.");
        return (filename, bytes);
    }

    internal static async Task<PdfReading> ReadPdf(byte[] bytes, CancellationToken cancellationToken, bool queued = false)
    {
        var path = Path.Combine(Path.GetTempPath(), "imoveis-pdf-" + Guid.NewGuid().ToString("N"));
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        try
        {
            await File.WriteAllBytesAsync(path, bytes, deadline.Token);

            using var process = new Process
            {
                StartInfo = new ProcessStartInfo("pdftotext")
                {
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    ArgumentList = { "-layout", "-enc", "UTF-8", "-l", (MaxPages + 1).ToString(), path, "-" }
                }
            };
            if (!process.Start())
                throw new PdfReadException("O extrator de PDF está indisponível.", 503);

            try
            {
                var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
                var text = new System.Text.StringBuilder();
                var buffer = new char[4096];
                int read;
                while ((read = await process.StandardOutput.ReadAsync(buffer.AsMemory(), deadline.Token)) > 0)
                {
                    if (text.Length + read > MaxTextChars)
                        throw new PdfReadException("O PDF contém muito texto. Divida o arquivo em partes menores.");
                    text.Append(buffer, 0, read);
                }
                await process.WaitForExitAsync(deadline.Token);
                await errors;
                if (process.ExitCode != 0)
                    throw new PdfReadException("Não foi possível ler o PDF. Confira se o arquivo está íntegro e sem senha.");
                var pages = text.ToString().Split('\f');
                if (pages[^1].Length == 0) pages = pages[..^1];
                if (pages.Length > MaxPages)
                    throw new PdfReadException("Divida o PDF em arquivos de até 100 páginas.");
                var scannedPages = Enumerable.Range(0, pages.Length)
                    .Where(index => string.IsNullOrWhiteSpace(pages[index])).ToArray();
                var pageMethods = pages.Select(page => string.IsNullOrWhiteSpace(page) ? null : "digital").ToArray();
                if (scannedPages.Length == 0 && pages.Length > 0)
                    return new PdfReading(pages, [], pageMethods);

                var hasDigitalText = scannedPages.Length < pages.Length;
                var pendingPages = scannedPages.Select(index => index + 1).ToArray();
                if (scannedPages.Length is < 1 or > MaxOcrPages)
                    return hasDigitalText
                        ? new PdfReading(pages, pendingPages, pageMethods)
                        : throw new PdfReadException("Divida PDFs digitalizados em arquivos de até 20 páginas.");
                if (queued) await OcrSlots.WaitAsync(deadline.Token);
                else if (!await OcrSlots.WaitAsync(0, deadline.Token))
                    return hasDigitalText
                        ? new PdfReading(pages, pendingPages, pageMethods)
                        : throw new PdfReadException("O OCR está ocupado. Tente novamente.", 429);
                try
                {
                    deadline.CancelAfter(TimeSpan.FromSeconds(60));
                    await RecognizePages(path, pages, pageMethods, scannedPages, deadline.Token);
                }
                catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                {
                    // Keep digital text and any pages already recognized if OCR cannot finish.
                }
                finally { OcrSlots.Release(); }
                pendingPages = scannedPages.Where(index => string.IsNullOrWhiteSpace(pages[index]))
                    .Select(index => index + 1).ToArray();
                return pendingPages.Length < pages.Length
                    ? new PdfReading(pages, pendingPages, pageMethods)
                    : throw new PdfReadException("O OCR não encontrou texto legível no PDF.");
            }
            finally
            {
                if (!process.HasExited)
                {
                    try { process.Kill(entireProcessTree: true); }
                    catch (InvalidOperationException) { }
                }
            }
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw new PdfReadException("A extração demorou demais. Divida o PDF em partes menores.");
        }
        catch (InvalidDataException)
        {
            throw new PdfReadException("Não foi possível reconhecer o PDF digitalizado. Confira o arquivo ou divida-o em partes menores.");
        }
        catch (System.ComponentModel.Win32Exception)
        {
            throw new PdfReadException("O serviço de extração de PDF está indisponível.", 503);
        }
        finally { File.Delete(path); }
    }

    private static async Task RecognizePages(string pdf, string[] pages, string?[] pageMethods, int[] scannedPages, CancellationToken ct)
    {
        var directory = Directory.CreateTempSubdirectory("imoveis-ocr-");
        try
        {
            var recognized = new (string Text, string Method)?[pages.Length];
            try
            {
                await Parallel.ForEachAsync(scannedPages, new ParallelOptions
                {
                    MaxDegreeOfParallelism = 2,
                    CancellationToken = ct
                }, async (index, token) =>
                {
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                    timeout.CancelAfter(TimeSpan.FromSeconds(15));
                    var page = (index + 1).ToString(System.Globalization.CultureInfo.InvariantCulture);
                    var prefix = Path.Combine(directory.FullName, "page-" + page);
                    try
                    {
                        await RunPdfTool("pdftoppm",
                            ["-f", page, "-l", page, "-scale-to", "2400", "-singlefile", "-gray", pdf, prefix],
                            0, timeout.Token);
                        recognized[index] = await RecognizeImage(prefix + ".pgm", timeout.Token);
                    }
                    catch (InvalidDataException)
                    {
                        // Keep recognizing other pages when a single page cannot be read.
                    }
                    catch (OperationCanceledException) when (!token.IsCancellationRequested)
                    {
                        // Leave the timed-out page pending for review.
                    }
                    finally { File.Delete(prefix + ".pgm"); }
                });
            }
            finally
            {
                var remaining = MaxTextChars - pages.Sum(page => page.Length);
                foreach (var index in scannedPages)
                {
                    if (recognized[index] is not { } result || result.Text.Length > remaining) continue;
                    pages[index] = result.Text;
                    pageMethods[index] = result.Method;
                    remaining -= result.Text.Length;
                }
            }
        }
        finally { directory.Delete(recursive: true); }
    }

    private static async Task<(string Text, string Method)?> RecognizeImage(string image, CancellationToken ct)
    {
        (string Tool, string[] Arguments)[] attempts =
        [
            ("tesseract", [image, "stdout", "-l", "por+eng"]),
            ("tesseract", [image, "stdout", "-l", "por+eng", "--psm", "11"]),
            ("gocr", ["-i", image])
        ];
        foreach (var (tool, arguments) in attempts)
        {
            try
            {
                var text = await RunPdfTool(tool, arguments, MaxTextChars, ct);
                if (text.Where(char.IsLetterOrDigit).Take(3).Count() == 3) return (text, tool);
            }
            catch (Exception error) when (error is InvalidDataException or System.ComponentModel.Win32Exception)
            {
                // Try the next configuration or engine if this one cannot read the page.
            }
        }
        return null;
    }

    internal static async Task<string> RunPdfTool(string tool, string[] arguments, int limit, CancellationToken ct)
    {
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo(tool)
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            }
        };
        foreach (var argument in arguments) process.StartInfo.ArgumentList.Add(argument);
        process.StartInfo.Environment["OMP_THREAD_LIMIT"] = "1";
        if (!process.Start()) throw new InvalidDataException();
        try
        {
            var errors = process.StandardError.BaseStream.CopyToAsync(Stream.Null, ct);
            var text = new System.Text.StringBuilder();
            var buffer = new char[4096];
            int read;
            while ((read = await process.StandardOutput.ReadAsync(buffer.AsMemory(), ct)) > 0)
            {
                if (text.Length + read > limit) throw new InvalidDataException();
                text.Append(buffer, 0, read);
            }
            await process.WaitForExitAsync(ct);
            await errors;
            if (process.ExitCode != 0) throw new InvalidDataException();
            return text.ToString();
        }
        finally
        {
            if (!process.HasExited)
            {
                try
                {
                    process.Kill(entireProcessTree: true);
                    await process.WaitForExitAsync(CancellationToken.None);
                }
                catch (InvalidOperationException) { }
            }
        }
    }
}
