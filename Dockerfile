FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY src/Imoveis.Web/Imoveis.Web.csproj Imoveis.Web/
RUN dotnet restore Imoveis.Web/Imoveis.Web.csproj
COPY src/Imoveis.Web/ Imoveis.Web/
RUN dotnet publish Imoveis.Web/Imoveis.Web.csproj --no-restore -c Release -o /out \
    && test -s /out/wwwroot/index.html && test -s /out/wwwroot/app.js

FROM mcr.microsoft.com/dotnet/aspnet:10.0
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-por tesseract-ocr-eng gocr \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /media/imoveis /keys \
    && chown -R app:app /media/imoveis /keys
WORKDIR /app
COPY --from=build /out .
ENV ASPNETCORE_WEBROOT=/app/wwwroot
USER app
ENTRYPOINT ["dotnet","Imoveis.Web.dll"]
