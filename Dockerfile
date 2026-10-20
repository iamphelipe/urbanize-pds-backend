# ==========================================================
# Urbanize Backend - Build
# ==========================================================

FROM node:24-bookworm-slim AS builder

WORKDIR /app

# Dependencias de sistema necessarias para o Prisma
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Instalar dependencias utilizando o lockfile
COPY package.json package-lock.json ./

RUN npm ci

# Gerar o Prisma Client
COPY prisma ./prisma

RUN npx prisma generate

# Compilar o backend TypeScript
COPY tsconfig.json ./
COPY src ./src

RUN npm run build

# Remover dependencias exclusivas de desenvolvimento
RUN npm prune --omit=dev


# ==========================================================
# Urbanize Backend - Runtime
# ==========================================================

FROM node:24-bookworm-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3333

# Certificados e bibliotecas necessarias em producao
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       openssl ca-certificates gosu \
    && rm -rf /var/lib/apt/lists/*

# CA publica usada pelo Prisma para validar o certificado do Supabase Pooler.
COPY --chmod=0644 prisma/.supabase-ca.crt /etc/ssl/certs/supabase-ca.crt

RUN test -s /etc/ssl/certs/supabase-ca.crt \
    && test "$(stat -c '%a' /etc/ssl/certs/supabase-ca.crt)" = "644" \
    && openssl x509 -in /etc/ssl/certs/supabase-ca.crt -noout

# Copiar somente os artefatos necessarios
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/prisma ./prisma

# Preparar apenas o diretorio efemero de processamento das imagens.
RUN mkdir -p /tmp/urbanize-uploads \
    && chown node:node /tmp/urbanize-uploads

# Executar a API sem privilegios de root
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY --chmod=755 docker-migrate.sh /usr/local/bin/docker-migrate.sh

# Normalizar scripts vindos de checkouts Windows antes da execucao no Linux.
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh /usr/local/bin/docker-migrate.sh \
    && sh -n /usr/local/bin/docker-entrypoint.sh \
    && sh -n /usr/local/bin/docker-migrate.sh
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

EXPOSE 3333

CMD ["node", "dist/server.js"]
