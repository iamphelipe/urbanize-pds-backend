BEGIN;

-- Interrompe com segurança caso já existam contas que
-- se tornariam duplicadas após normalizar o e-mail.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "User"
    GROUP BY LOWER(BTRIM("email"))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Existem e-mails duplicados ao ignorar maiúsculas e minúsculas';
  END IF;
END
$$;

-- Normaliza os dados existentes.
UPDATE "User"
SET "email" = LOWER(BTRIM("email"))
WHERE "email" IS DISTINCT FROM LOWER(BTRIM("email"));

-- A restrição única existente passa a ser suficiente,
-- pois todos os valores serão obrigatoriamente normalizados.
ALTER TABLE "User"
ADD CONSTRAINT "User_email_normalized_check"
CHECK ("email" = LOWER(BTRIM("email")))
NOT VALID;

ALTER TABLE "User"
VALIDATE CONSTRAINT "User_email_normalized_check";

COMMIT;