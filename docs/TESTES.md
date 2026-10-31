# Testes de Software — Urbanize PDS

Versão inicial: `v1.0.0-pds`. Execute os testes apenas no ambiente acadêmico, usando contas e dados fictícios.

## Registro individual

- Autor e data:
- Versão/commit e ambiente:
- Perfil de usuário:
- Identificador e funcionalidade:
- Pré-condições e dados usados:
- Passos para reprodução:
- Resultado esperado:
- Resultado observado:
- Situação: aprovado / reprovado / bloqueado.
- Gravidade, evidências e sugestão:

## Correções

Crie uma issue por problema. Vincule o pull request à issue. Após a correção, repita o cenário e registre o resultado e o commit. Publique uma nova tag, por exemplo `v1.0.1-pds`, e descreva correções, testes executados e limitações conhecidas. Gere site e aplicativo usando os serviços acadêmicos correspondentes.

A versão inicial é uma base para avaliação e não uma declaração de ausência de falhas.

## Reteste RT-D01 — UF inexistente no município

- Cadastro e edição aceitam somente as 27 siglas oficiais, incluindo DF.
- Siglas minúsculas e espaços externos são normalizados: ` go ` vira `GO`.
- `XX`, `BR`, números e campos vazios são rejeitados antes do serviço de persistência.
- A atualização somente de nome ou status continua funcionando sem reenviar a UF.
- Testes de regressão: `node --test -r ts-node/register/transpile-only tests/municipalityState.test.ts` (também incluídos em `npm run test:unit`).
- Não é necessária migração do banco. Registros antigos com UF incorreta devem ser corrigidos explicitamente; a alteração não exclui dados existentes.

## RT-D03 — Data de nascimento ao editar usuário

- A listagem de usuários deve devolver `birthDate`, já armazenado pelo fluxo de salvamento.
- Reteste: como ADMIN, abra um usuário com data cadastrada, confira o preenchimento, altere e salve, atualize a página e abra novamente. A data deve permanecer igual.
- Editar outro campo sem reenviar a data não deve apagá-la. Usuários sem data cadastrada continuam com valor nulo.
- O teste `tests/userBirthDate.test.ts` cobre listagem, serialização, salvamento e nova leitura, e integra `npm run test:unit`.
- Correção somente no backend, sem migração de banco, novo deploy do painel ou novo APK.
