import { MediaStorageTaskStatus } from "@prisma/client";

import { imageStorage } from "../config/imageStorage";
import { prisma } from "../lib/prisma";
import { mediaStorageBucket } from "./mediaStorageTaskService";
import { ImageStorage } from "../storage/imageStorage";
import {
  imageUrlPathToObjectKey,
  objectKeyToImageUrlPath,
} from "../storage/objectKey";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 500;
const ORPHAN_GRACE_MS = 24 * 60 * 60_000;
const CONFIRMATION_INTERVAL_MS = 60 * 60_000;

export interface MediaReconciliationCursor {
  requestImageId?: string;
  completionImageId?: string;
  rootObjectCursor?: string;
  completionObjectCursor?: string;
}

function nextDatabaseCursor<T extends { id: string }>(rows: T[], limit: number) {
  return rows.length === limit ? rows[rows.length - 1]?.id : undefined;
}

async function inspectDatabaseReferences(
  cursor: MediaReconciliationCursor,
  limit: number,
  storage: ImageStorage,
) {
  const [requestImages, completionImages] = await Promise.all([
    prisma.serviceRequestImage.findMany({
      where: cursor.requestImageId
        ? { id: { gt: cursor.requestImageId } }
        : undefined,
      orderBy: { id: "asc" },
      take: limit,
      select: { id: true, imageUrl: true },
    }),
    prisma.serviceRequestCompletionImage.findMany({
      where: cursor.completionImageId
        ? { id: { gt: cursor.completionImageId } }
        : undefined,
      orderBy: { id: "asc" },
      take: limit,
      select: { id: true, imageUrl: true },
    }),
  ]);
  const missingDatabaseObjects: Array<{
    table: "ServiceRequestImage" | "ServiceRequestCompletionImage";
    recordId: string;
  }> = [];
  const invalidDatabasePaths: Array<{
    table: "ServiceRequestImage" | "ServiceRequestCompletionImage";
    recordId: string;
  }> = [];
  const storageCheckFailures: Array<{
    table: "ServiceRequestImage" | "ServiceRequestCompletionImage";
    recordId: string;
  }> = [];

  for (const [table, rows] of [
    ["ServiceRequestImage", requestImages],
    ["ServiceRequestCompletionImage", completionImages],
  ] as const) {
    for (const row of rows) {
      let objectKey: string;

      try {
        objectKey = imageUrlPathToObjectKey(row.imageUrl);
      } catch {
        invalidDatabasePaths.push({ table, recordId: row.id });
        continue;
      }

      try {
        if (!(await storage.exists(objectKey))) {
          missingDatabaseObjects.push({ table, recordId: row.id });
        }
      } catch {
        storageCheckFailures.push({ table, recordId: row.id });
      }
    }
  }

  return {
    missingDatabaseObjects,
    invalidDatabasePaths,
    storageCheckFailures,
    nextRequestImageId: nextDatabaseCursor(requestImages, limit),
    nextCompletionImageId: nextDatabaseCursor(completionImages, limit),
  };
}

async function observeStorageObjects(
  prefix: "" | "service-request-completions/",
  cursor: string | undefined,
  limit: number,
  storage: ImageStorage,
  now: Date,
) {
  const page = await storage.list({ prefix, cursor, limit });
  const orphanCandidates: Array<{
    observationId: string;
    confirmed: boolean;
    observationCount: number;
  }> = [];
  const graceCutoff = new Date(now.getTime() - ORPHAN_GRACE_MS);
  const confirmationCutoff = new Date(
    now.getTime() - CONFIRMATION_INTERVAL_MS,
  );

  for (const object of page.objects) {
    const imageUrl = objectKeyToImageUrlPath(object.objectKey);
    const [requestReference, completionReference, activeTask] =
      await Promise.all([
        prisma.serviceRequestImage.findFirst({
          where: { imageUrl },
          select: { id: true },
        }),
        prisma.serviceRequestCompletionImage.findFirst({
          where: { imageUrl },
          select: { id: true },
        }),
        prisma.mediaStorageTask.findFirst({
          where: {
            bucket: mediaStorageBucket,
            objectKey: object.objectKey,
            status: {
              in: [
                MediaStorageTaskStatus.PENDING,
                MediaStorageTaskStatus.PROCESSING,
              ],
            },
          },
          select: { id: true },
        }),
      ]);

    if (requestReference || completionReference || activeTask) {
      await prisma.mediaStorageOrphanObservation.updateMany({
        where: {
          bucket: mediaStorageBucket,
          objectKey: object.objectKey,
          resolvedAt: null,
        },
        data: { resolvedAt: now },
      });
      continue;
    }

    if (object.createdAt > graceCutoff) continue;

    const existing = await prisma.mediaStorageOrphanObservation.findUnique({
      where: {
        bucket_objectKey: {
          bucket: mediaStorageBucket,
          objectKey: object.objectKey,
        },
      },
    });

    if (!existing || existing.resolvedAt) {
      const observation = await prisma.mediaStorageOrphanObservation.upsert({
        where: {
          bucket_objectKey: {
            bucket: mediaStorageBucket,
            objectKey: object.objectKey,
          },
        },
        create: {
          bucket: mediaStorageBucket,
          objectKey: object.objectKey,
          firstSeenAt: now,
          lastSeenAt: now,
        },
        update: {
          firstSeenAt: now,
          lastSeenAt: now,
          observationCount: 1,
          confirmedAt: null,
          resolvedAt: null,
        },
      });
      orphanCandidates.push({
        observationId: observation.id,
        confirmed: false,
        observationCount: 1,
      });
      continue;
    }

    let observation = existing;

    if (existing.lastSeenAt <= confirmationCutoff) {
      const nextCount = existing.observationCount + 1;
      observation = await prisma.mediaStorageOrphanObservation.update({
        where: { id: existing.id },
        data: {
          lastSeenAt: now,
          observationCount: nextCount,
          confirmedAt: nextCount >= 2 ? existing.confirmedAt ?? now : null,
        },
      });
    }

    orphanCandidates.push({
      observationId: observation.id,
      confirmed: Boolean(observation.confirmedAt),
      observationCount: observation.observationCount,
    });
  }

  return { orphanCandidates, nextCursor: page.nextCursor ?? undefined };
}

export async function reconcileMediaStoragePage(options: {
  cursor?: MediaReconciliationCursor;
  limit?: number;
  storage?: ImageStorage;
  now?: Date;
} = {}) {
  const cursor = options.cursor ?? {};
  const limit = Math.max(
    1,
    Math.min(options.limit ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
  );
  const storage = options.storage ?? imageStorage;
  const now = options.now ?? new Date();
  const [database, rootObjects, completionObjects, taskSummary, stuckTasks] =
    await Promise.all([
      inspectDatabaseReferences(cursor, limit, storage),
      observeStorageObjects(
        "",
        cursor.rootObjectCursor,
        limit,
        storage,
        now,
      ),
      observeStorageObjects(
        "service-request-completions/",
        cursor.completionObjectCursor,
        limit,
        storage,
        now,
      ),
      prisma.mediaStorageTask.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      prisma.mediaStorageTask.count({
        where: {
          status: MediaStorageTaskStatus.PROCESSING,
          OR: [
            { leaseExpiresAt: null },
            { leaseExpiresAt: { lte: now } },
          ],
        },
      }),
    ]);

  return {
    missingDatabaseObjects: database.missingDatabaseObjects,
    invalidDatabasePaths: database.invalidDatabasePaths,
    storageCheckFailures: database.storageCheckFailures,
    orphanCandidates: [
      ...rootObjects.orphanCandidates,
      ...completionObjects.orphanCandidates,
    ],
    taskSummary,
    stuckTasks,
    nextCursor: {
      requestImageId: database.nextRequestImageId,
      completionImageId: database.nextCompletionImageId,
      rootObjectCursor: rootObjects.nextCursor,
      completionObjectCursor: completionObjects.nextCursor,
    } satisfies MediaReconciliationCursor,
  };
}

export const mediaStorageReconciliationConstants = {
  CONFIRMATION_INTERVAL_MS,
  ORPHAN_GRACE_MS,
};
