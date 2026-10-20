-- CreateEnum
CREATE TYPE "UserAccountStatus" AS ENUM ('ACTIVE', 'DELETION_PENDING');

-- CreateEnum
CREATE TYPE "CitizenAccountDeletionStatus" AS ENUM ('PENDING_CONFIRMATION', 'SCHEDULED', 'PROCESSING', 'CANCELED');

-- DropForeignKey
ALTER TABLE "ServiceRequest" DROP CONSTRAINT "ServiceRequest_citizenId_fkey";

-- DropForeignKey
ALTER TABLE "service_request_histories" DROP CONSTRAINT "service_request_histories_changedById_fkey";

-- AlterTable
ALTER TABLE "ServiceRequest" ALTER COLUMN "citizenId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "accountStatus" "UserAccountStatus" NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE "service_request_histories" ALTER COLUMN "changedById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CitizenAccountDeletion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "CitizenAccountDeletionStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "codeHash" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "codeExpiresAt" TIMESTAMP(3),
    "resendAvailableAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "scheduledFor" TIMESTAMP(3),
    "reactivationTokenHash" TEXT,
    "reactivationExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CitizenAccountDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CitizenAccountDeletion_userId_key" ON "CitizenAccountDeletion"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CitizenAccountDeletion_reactivationTokenHash_key" ON "CitizenAccountDeletion"("reactivationTokenHash");

-- CreateIndex
CREATE INDEX "CitizenAccountDeletion_codeExpiresAt_idx" ON "CitizenAccountDeletion"("codeExpiresAt");

-- CreateIndex
CREATE INDEX "CitizenAccountDeletion_status_scheduledFor_idx" ON "CitizenAccountDeletion"("status", "scheduledFor");

-- AddForeignKey
ALTER TABLE "CitizenAccountDeletion" ADD CONSTRAINT "CitizenAccountDeletion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_citizenId_fkey" FOREIGN KEY ("citizenId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_histories" ADD CONSTRAINT "service_request_histories_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
