#!/bin/sh
set -eu

if [ -z "${MIGRATION_DATABASE_URL:-}" ]; then
  printf '%s\n' 'MIGRATION_DATABASE_URL e obrigatoria para o release; configure a conexao do urbanize_migrator no Fly.io.' >&2
  exit 1
fi

# Usar a credencial de migracao apenas neste processo de release.
export DATABASE_URL="$MIGRATION_DATABASE_URL"
unset MIGRATION_DATABASE_URL
exec node /app/node_modules/prisma/build/index.js migrate deploy
