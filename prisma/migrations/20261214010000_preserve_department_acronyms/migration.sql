-- Corrige os nomes já cadastrados, preservando os vínculos das secretarias.
UPDATE "Department"
SET "name" = regexp_replace(
  regexp_replace("name", $pattern$\msdu\M$pattern$, 'SDU', 'gi'),
  $pattern$\mseinfra\M$pattern$, 'SEINFRA', 'gi'
)
WHERE "name" <> regexp_replace(
  regexp_replace("name", $pattern$\msdu\M$pattern$, 'SDU', 'gi'),
  $pattern$\mseinfra\M$pattern$, 'SEINFRA', 'gi'
);
