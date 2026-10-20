-- CreateTable
CREATE TABLE "PendingCitizenEmailChange" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "newEmail" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resendAvailableAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingCitizenEmailChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PendingCitizenEmailChange_userId_key" ON "PendingCitizenEmailChange"("userId");

-- CreateIndex
CREATE INDEX "PendingCitizenEmailChange_newEmail_idx" ON "PendingCitizenEmailChange"("newEmail");

-- CreateIndex
CREATE INDEX "PendingCitizenEmailChange_expiresAt_idx" ON "PendingCitizenEmailChange"("expiresAt");

-- AddForeignKey
ALTER TABLE "PendingCitizenEmailChange" ADD CONSTRAINT "PendingCitizenEmailChange_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
