ALTER TYPE "AuthProvider" ADD VALUE 'APPLE';
ALTER TABLE "UserAuthIdentity" ADD COLUMN "providerRefreshTokenEncrypted" TEXT;
ALTER TABLE "PendingSocialAuthentication" ADD COLUMN "providerRefreshTokenEncrypted" TEXT;
CREATE TABLE "AppleAuthenticationChallenge" ("tokenHash" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, CONSTRAINT "AppleAuthenticationChallenge_pkey" PRIMARY KEY ("tokenHash"));
CREATE INDEX "AppleAuthenticationChallenge_expiresAt_idx" ON "AppleAuthenticationChallenge"("expiresAt");
CREATE TABLE "AppleTokenRevocationTask" ("id" TEXT NOT NULL, "tokenEncrypted" TEXT NOT NULL, "attempts" INTEGER NOT NULL DEFAULT 0, "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "AppleTokenRevocationTask_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "AppleTokenRevocationTask_tokenEncrypted_key" ON "AppleTokenRevocationTask"("tokenEncrypted");
CREATE INDEX "AppleTokenRevocationTask_nextAttemptAt_idx" ON "AppleTokenRevocationTask"("nextAttemptAt");
