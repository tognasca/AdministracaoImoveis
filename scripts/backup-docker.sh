#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 1 || -e "$1" ]]; then
  echo 'Uso: scripts/backup-docker.sh DIRETORIO_NOVO' >&2
  exit 2
fi

if [[ -z "$(docker compose ps --status running -q web)" ]]; then
  echo 'Inicie o serviço web antes de executar o backup.' >&2
  exit 1
fi

destination=$1
mkdir -- "$destination"
resume_web() {
  docker compose start web
}
trap resume_web EXIT
docker compose stop web
docker compose exec -T db pg_dump -U imoveis -d imoveis -Fc > "$destination/imoveis.dump"
docker compose exec -T db pg_restore -l < "$destination/imoveis.dump" > /dev/null
docker compose run --rm --no-deps -T --entrypoint tar web -C / -czf - media/imoveis keys > "$destination/arquivos.tar.gz"
tar -tzf "$destination/arquivos.tar.gz" > /dev/null
(
  cd -- "$destination"
  sha256sum imoveis.dump arquivos.tar.gz > SHA256SUMS
)
trap - EXIT
resume_web
printf 'Backup concluído em %s\n' "$destination"
