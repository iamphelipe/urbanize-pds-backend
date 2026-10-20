#!/bin/sh
set -eu

# Preparar apenas o diretorio efemero para o usuario da API.
mkdir -p /tmp/urbanize-uploads
chown node:node /tmp/urbanize-uploads

# Arquivos novos devem ser privados por padrao.
umask 077

# A API nao recebe a credencial de migracao em seu ambiente.
if [ "${RELEASE_COMMAND:-}" != "1" ]; then
  unset MIGRATION_DATABASE_URL
fi

# Executar a API sem privilegios de root.
exec gosu node:node "$@"
