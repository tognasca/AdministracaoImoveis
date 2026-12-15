using System.Globalization;
using System.Xml;
using System.Xml.Linq;

static class PdfImageImportEndpoints
{
    private const int MaxPdfBytes = 8_000_000;
    private const int MaxImages = 40;
    private const int MaxImageBytes = 2_000_000;
    private const int MaxTotalBytes = 12_000_000;

    public static void Map(RouteGroupBuilder admin) =>
        admin.MapPost("/importacoes/pdf/imagens", Extract).TrackImportFailure("Extração de imagens do PDF");

    private static async Task<IResult> Extract(HttpRequest request, CancellationToken ct)
    {
        if (!request.HasFormContentType || request.ContentLength > MaxPdfBytes + 65536)
            return Results.BadRequest("Envie um PDF de até 8 MB.");
        IFormCollection form;
        try { form = await request.ReadFormAsync(ct); }
        catch (InvalidDataException) { return Results.BadRequest("Arquivo muito grande."); }
        var file = form.Files.Count == 1 ? form.Files.GetFile("file") : null;
        if (file is null || file.Length is < 5 or > MaxPdfBytes ||
            !string.Equals(Path.GetExtension(file.FileName), ".pdf", StringComparison.OrdinalIgnoreCase))
            return Results.BadRequest("Selecione um PDF válido de até 8 MB.");

        var directory = Path.Combine(Path.GetTempPath(), "imoveis-pdf-images-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            var pdf = Path.Combine(directory, "source.pdf");
            await using (var input = file.OpenReadStream())
            await using (var output = new FileStream(pdf, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
            {
                var header = new byte[5];
                await input.ReadExactlyAsync(header, deadline.Token);
                if (!header.AsSpan().SequenceEqual("%PDF-"u8))
                    return Results.BadRequest("O arquivo não é um PDF.");
                await output.WriteAsync(header, deadline.Token);
                await input.CopyToAsync(output, deadline.Token);
            }

            var listing = await PdfImportEndpoints.RunPdfTool("pdfimages", ["-f", "1", "-l", "100", "-list", pdf],
                32_000, deadline.Token);
            var pages = new Dictionary<int, int>();
            var listedImages = 0;
            long totalPixels = 0;
            foreach (var line in listing.Split('\n').Skip(2))
            {
                var columns = line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
                if (columns.Length == 0) continue;
                if (columns.Length < 5 || !int.TryParse(columns[0], NumberStyles.None, CultureInfo.InvariantCulture, out var page) ||
                    !int.TryParse(columns[1], NumberStyles.None, CultureInfo.InvariantCulture, out var index) ||
                    !int.TryParse(columns[3], NumberStyles.None, CultureInfo.InvariantCulture, out var width) ||
                    !int.TryParse(columns[4], NumberStyles.None, CultureInfo.InvariantCulture, out var height) ||
                    width is < 1 or > 8000 || height is < 1 or > 8000)
                    return Results.BadRequest("As dimensões das imagens do PDF excedem o limite permitido.");
                totalPixels += (long)width * height;
                if (++listedImages > MaxImages || totalPixels > 30_000_000)
                    return Results.BadRequest("O PDF contém imagens demais ou muito grandes. Divida o arquivo.");
                if (columns[2] == "image") pages[index] = page;
            }
            if (pages.Count == 0)
                return Results.Ok(new { count = 0, images = Array.Empty<object>() });

            if (request.Query["layout"] == "true")
            {
                try
                {
                    var result = await ReadLayout(pdf, directory, deadline.Token);
                    if (result is not null) return Results.Ok(result);
                }
                catch (Exception error) when (error is InvalidDataException or XmlException or System.ComponentModel.Win32Exception)
                {
                    // Image extraction remains available when position data cannot be recovered.
                }
            }

            await PdfImportEndpoints.RunPdfTool("pdfimages",
                ["-png", "-f", "1", "-l", "100", pdf, Path.Combine(directory, "photo")], 0, deadline.Token);
            var files = Directory.EnumerateFiles(directory, "photo-*.png").OrderBy(x => x, StringComparer.Ordinal).ToArray();
            if (files.Length > MaxImages)
                return Results.BadRequest("O PDF tem mais de 40 imagens. Divida o arquivo.");
            if (files.Sum(x => new FileInfo(x).Length) > MaxTotalBytes ||
                files.Any(x => new FileInfo(x).Length > MaxImageBytes))
                return Results.BadRequest("As imagens extraídas excedem o limite permitido.");
            var images = new List<object>();
            foreach (var path in files)
            {
                var filename = Path.GetFileName(path);
                if (!int.TryParse(Path.GetFileNameWithoutExtension(path).AsSpan("photo-".Length), out var index)
                    || !pages.TryGetValue(index, out var page)) continue;
                var bytes = await File.ReadAllBytesAsync(path, deadline.Token);
                if (bytes.Length < 12 || MediaStore.Detect(bytes.AsSpan(0, 12)) != "image/png")
                    continue;
                images.Add(new { filename, page, contentType = "image/png",
                    base64 = Convert.ToBase64String(bytes) });
            }
            return Results.Ok(new { count = images.Count, images,
                warning = "Confira a associação de cada foto ao imóvel antes de salvar." });
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Results.BadRequest("A extração excedeu o tempo limite.");
        }
        catch (InvalidDataException)
        {
            return Results.BadRequest("Não foi possível extrair as imagens deste PDF.");
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return Results.Problem("O extrator de imagens está indisponível.", statusCode: 503);
        }
        finally
        {
            try { Directory.Delete(directory, recursive: true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
    private sealed record Bounds(double Left, double Top, double Width, double Height);
    private sealed record EmbeddedImage(string Filename, int Page, string ContentType, string Base64, Bounds Bounds);
    private sealed record TextPosition(string Text, Bounds Bounds);
    private sealed record PageLayout(int Page, TextPosition[] Text);

    private static async Task<object?> ReadLayout(string pdf, string directory, CancellationToken ct)
    {
        var layoutPath = Path.Combine(directory, "layout");
        await PdfImportEndpoints.RunPdfTool("pdftohtml",
            ["-xml", "-nomerge", "-fmt", "png", "-q", "-f", "1", "-l", "100", pdf, layoutPath], 32_000, ct);
        var xmlFile = layoutPath + ".xml";
        if (!File.Exists(xmlFile) || new FileInfo(xmlFile).Length > 2_000_000) return null;
        await using var stream = File.OpenRead(xmlFile);
        using var reader = XmlReader.Create(stream, new XmlReaderSettings
        {
            Async = true, DtdProcessing = DtdProcessing.Ignore, XmlResolver = null, MaxCharactersInDocument = 2_000_000
        });
        var document = await XDocument.LoadAsync(reader, LoadOptions.None, ct);
        var images = new List<EmbeddedImage>();
        var layouts = new List<PageLayout>();
        long total = 0;
        foreach (var element in document.Root!.Elements("page"))
        {
            if (!int.TryParse((string?)element.Attribute("number"), out var number) ||
                Number(element, "width") is not { } width || width <= 0 ||
                Number(element, "height") is not { } height || height <= 0) continue;
            Bounds? Position(XElement item)
            {
                if (Number(item, "left") is not { } left || Number(item, "top") is not { } top ||
                    Number(item, "width") is not { } w || Number(item, "height") is not { } h || w <= 0 || h <= 0)
                    return null;
                return new(left / width, top / height, w / width, h / height);
            }
            foreach (var image in element.Elements("image"))
            {
                var filename = Path.GetFileName((string?)image.Attribute("src"));
                if (filename is null || !filename.StartsWith("layout-", StringComparison.Ordinal) ||
                    Position(image) is not { } bounds) continue;
                var path = Path.Combine(directory, filename);
                if (!File.Exists(path)) continue;
                var length = new FileInfo(path).Length;
                total += length;
                if (images.Count >= MaxImages || total > MaxTotalBytes || length > MaxImageBytes) return null;
                var bytes = await File.ReadAllBytesAsync(path, ct);
                if (bytes.Length < 12 || MediaStore.Detect(bytes.AsSpan(0, 12)) is not ("image/png" or "image/jpeg")) continue;
                images.Add(new(filename, number, MediaStore.Detect(bytes.AsSpan(0, 12))!,
                    Convert.ToBase64String(bytes), bounds));
            }
            var text = new List<TextPosition>();
            foreach (var item in element.Elements("text"))
                if (Position(item) is { } bounds && !string.IsNullOrWhiteSpace(item.Value))
                    text.Add(new(item.Value.Trim(), bounds));
            layouts.Add(new(number, text.ToArray()));
        }
        return images.Count == 0 ? null : new { count = images.Count, images, layouts };
    }

    private static double? Number(XElement element, string name) =>
        double.TryParse((string?)element.Attribute(name), NumberStyles.Float, CultureInfo.InvariantCulture, out var number) &&
        double.IsFinite(number) ? number : null;

}
