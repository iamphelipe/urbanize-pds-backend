ALTER TABLE "User" ADD COLUMN "requestSuspendedUntil" TIMESTAMP(3);

CREATE TYPE "AbuseReportReason" AS ENUM ('SPAM', 'FALSE_INFORMATION', 'OFFENSIVE_CONTENT', 'OTHER');
CREATE TYPE "AbuseReportStatus" AS ENUM ('PENDING', 'DISMISSED', 'SUSPENDED');

CREATE TABLE "ServiceRequestAbuseReport" (
    "id" TEXT NOT NULL,
    "serviceRequestId" TEXT NOT NULL,
    "reporterId" TEXT,
    "reviewerId" TEXT,
    "reason" "AbuseReportReason" NOT NULL,
    "note" TEXT NOT NULL,
    "status" "AbuseReportStatus" NOT NULL DEFAULT 'PENDING',
    "decisionNote" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "suspensionUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ServiceRequestAbuseReport_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ServiceRequestAbuseReport_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ServiceRequestAbuseReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ServiceRequestAbuseReport_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ServiceRequestAbuseReport_serviceRequestId_reporterId_key" ON "ServiceRequestAbuseReport"("serviceRequestId", "reporterId");
CREATE INDEX "ServiceRequestAbuseReport_status_createdAt_idx" ON "ServiceRequestAbuseReport"("status", "createdAt");
CREATE INDEX "ServiceRequestAbuseReport_reporterId_idx" ON "ServiceRequestAbuseReport"("reporterId");
CREATE INDEX "ServiceRequestAbuseReport_reviewerId_idx" ON "ServiceRequestAbuseReport"("reviewerId");

ALTER TABLE "ServiceRequestAbuseReport" ENABLE ROW LEVEL SECURITY;
