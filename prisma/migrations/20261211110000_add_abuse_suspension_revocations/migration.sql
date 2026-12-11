ALTER TABLE "ServiceRequestAbuseReport"
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revocationNote" TEXT,
  ADD COLUMN IF NOT EXISTS "revokedById" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"ServiceRequestAbuseReport"'::regclass
      AND conname = 'ServiceRequestAbuseReport_revokedById_fkey'
  ) THEN
    ALTER TABLE "ServiceRequestAbuseReport"
      ADD CONSTRAINT "ServiceRequestAbuseReport_revokedById_fkey"
      FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "ServiceRequestAbuseReport_revokedById_idx"
  ON "ServiceRequestAbuseReport"("revokedById");
