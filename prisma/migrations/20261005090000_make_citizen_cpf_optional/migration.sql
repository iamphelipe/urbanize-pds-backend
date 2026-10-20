-- Preserve existing CPFs and their unique indexes; PostgreSQL allows multiple NULLs.
ALTER TABLE "User" ALTER COLUMN "cpf" DROP NOT NULL;
ALTER TABLE "PendingCitizenRegistration" ALTER COLUMN "cpf" DROP NOT NULL;
