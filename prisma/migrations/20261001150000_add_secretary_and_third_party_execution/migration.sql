-- CreateEnum
CREATE TYPE "ServiceRequestCompletionOrigin" AS ENUM ('EXECUTOR', 'SECRETARY', 'THIRD_PARTY', 'SECRETARY_AND_THIRD_PARTY');

-- CreateEnum
CREATE TYPE "ServiceRequestCompletionApprovalMethod" AS ENUM ('MANUAL_REVIEW', 'SECRETARY_DECLARATION');

-- DropForeignKey
ALTER TABLE "service_request_completions" DROP CONSTRAINT "service_request_completions_executorId_fkey";

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "secretaryExecutionStartedAt" TIMESTAMP(3),
ADD COLUMN     "secretaryExecutorId" TEXT;

-- AlterTable
ALTER TABLE "service_request_completions" ADD COLUMN     "approvalMethod" "ServiceRequestCompletionApprovalMethod" NOT NULL DEFAULT 'MANUAL_REVIEW',
ADD COLUMN     "executionSnapshot" JSONB,
ADD COLUMN     "externalReference" TEXT,
ADD COLUMN     "origin" "ServiceRequestCompletionOrigin" NOT NULL DEFAULT 'EXECUTOR',
ADD COLUMN     "performedAt" TIMESTAMP(3),
ADD COLUMN     "responsibleSecretaryId" TEXT,
ADD COLUMN     "submittedById" TEXT,
ADD COLUMN     "thirdPartyProviderId" TEXT,
ALTER COLUMN "executorId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "third_party_providers" (
    "id" TEXT NOT NULL,
    "municipalityId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "document" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "third_party_providers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "third_party_providers_municipalityId_name_idx" ON "third_party_providers"("municipalityId", "name");

-- CreateIndex
CREATE INDEX "service_request_completions_submittedById_idx" ON "service_request_completions"("submittedById");

-- CreateIndex
CREATE INDEX "service_request_completions_responsibleSecretaryId_idx" ON "service_request_completions"("responsibleSecretaryId");

-- CreateIndex
CREATE INDEX "service_request_completions_thirdPartyProviderId_idx" ON "service_request_completions"("thirdPartyProviderId");

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_secretaryExecutorId_fkey" FOREIGN KEY ("secretaryExecutorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_executorId_fkey" FOREIGN KEY ("executorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_responsibleSecretaryId_fkey" FOREIGN KEY ("responsibleSecretaryId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_thirdPartyProviderId_fkey" FOREIGN KEY ("thirdPartyProviderId") REFERENCES "third_party_providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "third_party_providers" ADD CONSTRAINT "third_party_providers_municipalityId_fkey" FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Preserve the author of historical executor submissions.
UPDATE "service_request_completions" SET "submittedById" = "executorId";

-- Direct declarations are always approved and distinguish system approval
-- from an independent human review.
ALTER TABLE "service_request_completions"
ADD CONSTRAINT "secretary_declaration_complete"
CHECK (
  "approvalMethod" <> 'SECRETARY_DECLARATION'
  OR (
    "status" = 'APPROVED' AND "origin" <> 'EXECUTOR'
    AND "submittedById" IS NOT NULL AND "responsibleSecretaryId" = "submittedById"
    AND "responsibleSecretaryId" IS NOT NULL
    AND "reviewedById" IS NULL AND "reviewedAt" IS NOT NULL
    AND "performedAt" IS NOT NULL AND "executionSnapshot" IS NOT NULL
    AND (
      ("origin" = 'SECRETARY' AND "executorId" = "submittedById" AND "executorId" IS NOT NULL AND "thirdPartyProviderId" IS NULL)
      OR ("origin" = 'THIRD_PARTY' AND "executorId" IS NULL AND "thirdPartyProviderId" IS NOT NULL)
      OR ("origin" = 'SECRETARY_AND_THIRD_PARTY' AND "executorId" = "submittedById" AND "executorId" IS NOT NULL AND "thirdPartyProviderId" IS NOT NULL)
    )
  )
);

-- The backend accesses this table through its database role. No public
-- Supabase REST access is granted.
ALTER TABLE "third_party_providers" ENABLE ROW LEVEL SECURITY;
