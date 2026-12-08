# Demonstração, backup e rollback

Use um projeto Compose separado com senhas próprias e diretório de mídia
exclusivo para a demonstração. Copie `.env.example` para `.env.demo` e preencha
as senhas, a porta e o diretório. O bootstrap do ambiente usa o administrador
`admin`. Gere o catálogo fictício depois que `/health` responder.

```bash
docker compose -p imoveis-demo --env-file .env.demo up -d --build
IMOVEIS_URL=http://127.0.0.1:5086 node scripts/preparar-demonstracao.mjs --base-de-demonstracao
```

Defina `IMOVEIS_ADMIN_PASSWORD` na sessão antes de executar o Node. O script
aceita até quatro fotos JPEG locais como argumentos adicionais, na ordem dos
códigos DEMO-101 a DEMO-104. Venda, locação e CRM funcionam sem IA paga,
Ollama ou conta de portal. Use `Development` para a demonstração em HTTP
local e `Production` atrás do proxy HTTPS de publicação.

## Backup

Execute na pasta do Compose da instalação. Para um projeto nomeado,
defina `COMPOSE_PROJECT_NAME` e, se aplicável, `COMPOSE_ENV_FILES`. Registre
a referência exata da imagem anterior à mudança e preserve sua configuração
separadamente. Guarde os arquivos em armazenamento privado. O pacote contém
dados de clientes, documentos e chaves de sessão.

```bash
scripts/backup-docker.sh /storage/backup/imoveis-2026-12-10
```

O script pausa o serviço web enquanto copia o banco, a mídia e as chaves.
Suspenda também outros processos que escrevam nesses locais. Um backup
concluído tem um arquivo `SHA256SUMS`.

## Restauração e rollback

Restaure em um projeto Compose novo, com banco vazio, volumes novos,
diretório de mídia próprio e porta livre. Na revisão exata que gerou o backup,
defina `IMOVEIS_IMAGE` com a referência preservada e use um arquivo de ambiente dedicado.
Confira também as regras de proxy e os domínios verificados quando o modo
multiempresa estiver ativo.

```bash
export COMPOSE_PROJECT_NAME=imoveis-rollback
export COMPOSE_ENV_FILES=.env.rollback
backup=/storage/backup/imoveis-2026-12-10
(cd "$backup" && sha256sum -c SHA256SUMS)
docker compose up -d --wait db
docker compose exec -T db pg_restore --exit-on-error --single-transaction \
  -U imoveis -d imoveis < "$backup/imoveis.dump"
docker compose run --rm --no-deps -T --user root --entrypoint sh web \
  -c 'tar -xzf - -C / && chown -R app:app /media/imoveis /keys' < "$backup/arquivos.tar.gz"
docker compose up -d --no-build web
```

Valide saúde, login, um imóvel com foto, um contato no CRM e uma consulta
ao catálogo no ambiente restaurado antes de mover o tráfego. Aponte o
proxy para a nova porta depois da validação. O banco original fica disponível
para investigação. Alterações feitas depois do backup precisam ser
reconciliadas antes de retomar a operação.
