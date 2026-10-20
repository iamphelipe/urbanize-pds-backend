-- CreateEnum
CREATE TYPE "MediaStorageOperation" AS ENUM ('ROLLBACK_UPLOAD', 'DELETE_OBJECT');

-- CreateEnum
CREATE TYPE "MediaStorageTaskStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELED');

-- CreateTable
CREATE TABLE "media_storage_tasks" (
    "id" TEXT NOT NULL,
    "operation" "MediaStorageOperation" NOT NULL,
    "status" "MediaStorageTaskStatus" NOT NULL DEFAULT 'PENDING',
    "bucket" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "media_storage_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_storage_orphan_observations" (
    "id" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "observationCount" INTEGER NOT NULL DEFAULT 1,
    "confirmedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "media_storage_orphan_observations_pkey" PRIMARY KEY ("id")
);

-- RLS is table-scoped in PostgreSQL. Runtime policies and grants for
-- urbanize_app are configured separately from the migration.
ALTER TABLE "media_storage_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "media_storage_orphan_observations" ENABLE ROW LEVEL SECURITY;

-- CreateIndex
CREATE INDEX "service_request_images_imageUrl_idx" ON "service_request_images"("imageUrl");

-- CreateIndex
CREATE INDEX "service_request_completion_images_imageUrl_idx" ON "service_request_completion_images"("imageUrl");

-- CreateIndex
CREATE INDEX "media_storage_tasks_status_nextAttemptAt_idx" ON "media_storage_tasks"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "media_storage_tasks_status_leaseExpiresAt_idx" ON "media_storage_tasks"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "media_storage_tasks_bucket_objectKey_idx" ON "media_storage_tasks"("bucket", "objectKey");

-- Only active work is unique. Terminal history does not prevent a later,
-- legitimate task for the same object.
CREATE UNIQUE INDEX "media_storage_tasks_active_object_key"
ON "media_storage_tasks"("bucket", "objectKey")
WHERE "status" IN ('PENDING', 'PROCESSING');

-- CreateIndex
CREATE UNIQUE INDEX "media_storage_orphan_observations_bucket_objectKey_key" ON "media_storage_orphan_observations"("bucket", "objectKey");

-- CreateIndex
CREATE INDEX "media_storage_orphan_observations_resolvedAt_confirmedAt_idx" ON "media_storage_orphan_observations"("resolvedAt", "confirmedAt");
