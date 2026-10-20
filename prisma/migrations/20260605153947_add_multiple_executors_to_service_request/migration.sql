/*
  Warnings:

  - You are about to drop the column `executorId` on the `ServiceRequest` table. All the data in the column will be lost.

*/
-- DropForeignKey
ALTER TABLE "ServiceRequest" DROP CONSTRAINT "ServiceRequest_executorId_fkey";

-- DropIndex
DROP INDEX "ServiceRequest_executorId_idx";

-- AlterTable
ALTER TABLE "ServiceRequest" DROP COLUMN "executorId";

-- CreateTable
CREATE TABLE "ServiceRequestExecutor" (
    "id" TEXT NOT NULL,
    "serviceRequestId" TEXT NOT NULL,
    "executorId" TEXT NOT NULL,
    "assignedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceRequestExecutor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceRequestExecutor_serviceRequestId_idx" ON "ServiceRequestExecutor"("serviceRequestId");

-- CreateIndex
CREATE INDEX "ServiceRequestExecutor_executorId_idx" ON "ServiceRequestExecutor"("executorId");

-- CreateIndex
CREATE INDEX "ServiceRequestExecutor_assignedById_idx" ON "ServiceRequestExecutor"("assignedById");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestExecutor_serviceRequestId_executorId_key" ON "ServiceRequestExecutor"("serviceRequestId", "executorId");

-- AddForeignKey
ALTER TABLE "ServiceRequestExecutor" ADD CONSTRAINT "ServiceRequestExecutor_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestExecutor" ADD CONSTRAINT "ServiceRequestExecutor_executorId_fkey" FOREIGN KEY ("executorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestExecutor" ADD CONSTRAINT "ServiceRequestExecutor_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
