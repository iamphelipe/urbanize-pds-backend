/*
  Warnings:

  - A unique constraint covering the columns `[serviceRequestId,attemptNumber]` on the table `service_request_completions` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "ServiceRequestCompletionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- DropIndex
DROP INDEX "service_request_completions_serviceRequestId_key";

-- AlterTable
ALTER TABLE "service_request_completions" ADD COLUMN     "attemptNumber" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "status" "ServiceRequestCompletionStatus" NOT NULL DEFAULT 'PENDING';

-- Backfill existing completion attempts
UPDATE "service_request_completions" AS completion
SET
  "status" = CASE
    WHEN request."status" = 'COMPLETED'
      THEN 'APPROVED'::"ServiceRequestCompletionStatus"
    ELSE 'PENDING'::"ServiceRequestCompletionStatus"
  END,
  "reviewedById" = CASE
    WHEN request."status" = 'COMPLETED'
      THEN request."completedValidatedById"
    ELSE NULL
  END,
  "reviewedAt" = CASE
    WHEN request."status" = 'COMPLETED'
      THEN request."completedValidatedAt"
    ELSE NULL
  END
FROM "ServiceRequest" AS request
WHERE request."id" = completion."serviceRequestId";

-- CreateIndex
CREATE INDEX "service_request_completions_serviceRequestId_status_idx" ON "service_request_completions"("serviceRequestId", "status");

-- CreateIndex
CREATE INDEX "service_request_completions_executorId_idx" ON "service_request_completions"("executorId");

-- CreateIndex
CREATE INDEX "service_request_completions_reviewedById_idx" ON "service_request_completions"("reviewedById");

-- CreateIndex
CREATE UNIQUE INDEX "service_request_completions_serviceRequestId_attemptNumber_key" ON "service_request_completions"("serviceRequestId", "attemptNumber");

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
