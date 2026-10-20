-- AlterTable
ALTER TABLE "User" ADD COLUMN     "emailVerifiedAt" TIMESTAMP(3);

-- Cidadãos existentes são considerados verificados para preservar o acesso.
UPDATE "User"
SET "emailVerifiedAt" = "createdAt"
WHERE "role" = 'CITIZEN';

-- CreateTable
CREATE TABLE "PendingCitizenRegistration" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "hashedPassword" TEXT NOT NULL,
    "phone" TEXT,
    "cpf" TEXT NOT NULL,
    "birthDate" TIMESTAMP(3),
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resendAvailableAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingCitizenRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PendingCitizenRegistration_email_key" ON "PendingCitizenRegistration"("email");

-- CreateIndex
CREATE UNIQUE INDEX "PendingCitizenRegistration_cpf_key" ON "PendingCitizenRegistration"("cpf");

-- CreateIndex
CREATE INDEX "PendingCitizenRegistration_expiresAt_idx" ON "PendingCitizenRegistration"("expiresAt");
