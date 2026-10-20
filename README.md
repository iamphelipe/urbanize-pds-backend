# Urbanize PDS — Backend

Projeto acadêmico de PDS e Testes de Software. Equipe: Phelipe, Alexandry, Letícia e Iury.

## Ambiente local

Requisitos: Node.js 24, npm 11, Docker Compose (ou PostgreSQL exclusivo para testes).

```bash
npm ci
node scripts/pds-setup.cjs
docker compose up -d db
npm run prisma:generate
npx prisma migrate deploy
npm run seed
npm run dev
```

API: http://localhost:3333/api. Leia `src/config/swagger.ts` para a rota da documentação. O banco local é `urbanize_pds` na porta 5433. O `.env` gerado contém segredos aleatórios e a senha do administrador `admin@urbanize-pds.test`; nunca o inclua em commits. O CPF zero é um marcador sintético exclusivo deste seed.

Pelo painel, o administrador pode cadastrar o município fictício e os perfis necessários aos testes: gestor, secretaria e executor. Cadastre também contas de cidadão com dados sintéticos. Não importe dados de pessoas reais.

## Serviços opcionais

E-mails externos, notificações push, monitoramento e armazenamento remoto começam desativados. Os fluxos que dependem de entrega real de e-mail ficam bloqueados até configurar um serviço acadêmico próprio. Google e Apple exigem aplicativos e credenciais próprios, opcionais. Não remova validações de autenticação para contornar a configuração.

## Verificação e entrega

```bash
npm run typecheck
npm run test:unit
```

Os testes de integração possuem preparação específica de banco; consulte `tests/checkTestDatabase.ts` antes de executá-los. Use um banco separado, com identificação de testes. Registre os resultados em `docs/TESTES.md`.

Uma hospedagem compartilhada com avaliadores ainda precisa ser configurada com banco, mídia persistente, HTTPS e credenciais próprios. Não há publicação automática neste repositório.
