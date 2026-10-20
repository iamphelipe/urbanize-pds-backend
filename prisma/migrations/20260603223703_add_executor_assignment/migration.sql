-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "executorId" TEXT;

-- CreateIndex
CREATE INDEX "ServiceRequest_executorId_idx" ON "ServiceRequest"("executorId");

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_executorId_fkey" FOREIGN KEY ("executorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
