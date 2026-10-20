-- CreateEnum
CREATE TYPE "AuthProvider" AS ENUM ('GOOGLE');

-- CreateEnum
CREATE TYPE "SocialAuthFlow" AS ENUM ('REGISTRATION', 'ACCOUNT_LINK');

-- AlterTable
ALTER TABLE "User" ALTER COLUMN "password" DROP NOT NULL;

-- CreateTable
CREATE TABLE "UserAuthIdentity" (
    "id" TEXT NOT NULL,
    "provider" "AuthProvider" NOT NULL,
    "providerSubject" TEXT NOT NULL,
    "providerEmail" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAuthIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PendingSocialAuthentication" (
    "id" TEXT NOT NULL,
    "provider" "AuthProvider" NOT NULL,
    "providerSubject" TEXT NOT NULL,
    "providerEmail" TEXT NOT NULL,
    "providerName" TEXT,
    "flow" "SocialAuthFlow" NOT NULL,
    "continuationTokenHash" TEXT NOT NULL,
    "verificationCodeHash" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resendAvailableAt" TIMESTAMP(3),
    "targetUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PendingSocialAuthentication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserAuthIdentity_userId_idx" ON "UserAuthIdentity"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "UserAuthIdentity_provider_providerSubject_key" ON "UserAuthIdentity"("provider", "providerSubject");

-- CreateIndex
CREATE UNIQUE INDEX "UserAuthIdentity_userId_provider_key" ON "UserAuthIdentity"("userId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "PendingSocialAuthentication_continuationTokenHash_key" ON "PendingSocialAuthentication"("continuationTokenHash");

-- CreateIndex
CREATE INDEX "PendingSocialAuthentication_providerEmail_idx" ON "PendingSocialAuthentication"("providerEmail");

-- CreateIndex
CREATE INDEX "PendingSocialAuthentication_targetUserId_idx" ON "PendingSocialAuthentication"("targetUserId");

-- CreateIndex
CREATE INDEX "PendingSocialAuthentication_expiresAt_idx" ON "PendingSocialAuthentication"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PendingSocialAuthentication_provider_providerSubject_key" ON "PendingSocialAuthentication"("provider", "providerSubject");

-- AddForeignKey
ALTER TABLE "UserAuthIdentity" ADD CONSTRAINT "UserAuthIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PendingSocialAuthentication" ADD CONSTRAINT "PendingSocialAuthentication_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
