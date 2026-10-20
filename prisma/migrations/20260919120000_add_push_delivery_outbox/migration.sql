-- CreateEnum
CREATE TYPE "PushDeliveryStatus" AS ENUM ('PENDING', 'PROCESSING', 'TICKETED', 'PROVIDER_ACCEPTED', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "push_deliveries" (
    "id" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "pushTokenId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "PushDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ticketId" TEXT,
    "ticketedAt" TIMESTAMP(3),
    "receiptCheckAt" TIMESTAMP(3),
    "receiptAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "lastErrorMessage" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "push_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_deliveries_ticketId_key" ON "push_deliveries"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "push_deliveries_notificationId_pushTokenId_key" ON "push_deliveries"("notificationId", "pushTokenId");

-- CreateIndex
CREATE INDEX "push_deliveries_status_nextAttemptAt_idx" ON "push_deliveries"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "push_deliveries_status_receiptCheckAt_idx" ON "push_deliveries"("status", "receiptCheckAt");

-- CreateIndex
CREATE INDEX "push_deliveries_lockedUntil_idx" ON "push_deliveries"("lockedUntil");

-- CreateIndex
CREATE INDEX "push_deliveries_userId_idx" ON "push_deliveries"("userId");

-- AddForeignKey
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_deliveries" ADD CONSTRAINT "push_deliveries_pushTokenId_fkey" FOREIGN KEY ("pushTokenId") REFERENCES "push_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;
