/*
  Warnings:

  - A unique constraint covering the columns `[clientRequestId]` on the table `ServiceRequest` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "clientRequestId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequest_clientRequestId_key" ON "ServiceRequest"("clientRequestId");
