import { reportWorkerError } from "../monitoring/reportWorkerError";
import { randomInt, randomUUID } from "node:crypto";
import {
  MediaStorageOperation,
  MediaStorageTaskStatus,
  Prisma,
} from "@prisma/client";

import { env } from "../config/env";
import { imageStorage } from "../config/imageStorage";
import { prisma } from "../lib/prisma";
import { mediaStorageBucket } from "../services/mediaStorageTaskService";
import {
  ImageStorage,
  ImageStorageError,
} from "../storage/imageStorage";
import {
  objectKeyToImageUrlPath,
  validateImageObjectKey,
} from "../storage/objectKey";

const WORKER_INTERVAL_MS = 30_000;
const LEASE_MS = 5 * 60_000;
const BATCH_SIZE = 50;
const MAX_ATTEMPTS = 8;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

export interface ClaimedMediaStorageTask {
  id: string;
  operation: MediaStorageOperation;
  bucket: string;
  objectKey: string;
  attemptCount: number;
  leaseToken: string;
  leaseExpiresAt: Date;
}

export interface MediaStorageTaskRepository {
  claim(now: Date, ids?: string[]): Promise<ClaimedMediaStorageTask[]>;
  countImageReferences(imageUrl: string): Promise<number>;
  hasCompetingUploadIntent(task: ClaimedMediaStorageTask): Promise<boolean>;
  renewLease(task: ClaimedMediaStorageTask, now: Date): Promise<boolean>;
  finish(
    task: ClaimedMediaStorageTask,
    status: typeof MediaStorageTaskStatus.COMPLETED | typeof MediaStorageTaskStatus.CANCELED,
    now: Date,
  ): Promise<boolean>;
  retryOrFail(
    task: ClaimedMediaStorageTask,
    errorCode: string,
    nextAttemptAt: Date | null,
  ): Promise<boolean>;
  failExhausted(now: Date): Promise<number>;
}

function claimableWhere(now: Date, ids?: string[]) {
  return {
    ...(ids && ids.length > 0 ? { id: { in: ids } } : {}),
    attemptCount: { lt: MAX_ATTEMPTS },
    OR: [
      {
        status: MediaStorageTaskStatus.PENDING,
        nextAttemptAt: { lte: now },
      },
      {
        status: MediaStorageTaskStatus.PROCESSING,
        OR: [
          { leaseExpiresAt: null },
          { leaseExpiresAt: { lte: now } },
        ],
      },
    ],
  } satisfies Prisma.MediaStorageTaskWhereInput;
}

export class PrismaMediaStorageTaskRepository
  implements MediaStorageTaskRepository
{
  async claim(now: Date, ids?: string[]) {
    const candidates = await prisma.mediaStorageTask.findMany({
      where: claimableWhere(now, ids),
      orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
      take: BATCH_SIZE,
      select: {
        id: true,
        operation: true,
        status: true,
        bucket: true,
        objectKey: true,
        attemptCount: true,
        leaseExpiresAt: true,
      },
    });
    const claimed: ClaimedMediaStorageTask[] = [];

    for (const candidate of candidates) {
      const leaseToken = randomUUID();
      const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
      const updated = await prisma.mediaStorageTask.updateMany({
        where: {
          id: candidate.id,
          attemptCount: candidate.attemptCount,
          OR: [
            {
              status: MediaStorageTaskStatus.PENDING,
              nextAttemptAt: { lte: now },
            },
            {
              status: MediaStorageTaskStatus.PROCESSING,
              OR: [
                { leaseExpiresAt: null },
                { leaseExpiresAt: { lte: now } },
              ],
            },
          ],
        },
        data: {
          status: MediaStorageTaskStatus.PROCESSING,
          attemptCount: { increment: 1 },
          leaseToken,
          leaseExpiresAt,
          lastErrorCode: null,
        },
      });

      if (updated.count === 1) {
        claimed.push({
          id: candidate.id,
          operation: candidate.operation,
          bucket: candidate.bucket,
          objectKey: candidate.objectKey,
          attemptCount: candidate.attemptCount + 1,
          leaseToken,
          leaseExpiresAt,
        });
      }
    }

    return claimed;
  }

  async countImageReferences(imageUrl: string) {
    const [requestImages, completionImages] = await Promise.all([
      prisma.serviceRequestImage.count({ where: { imageUrl } }),
      prisma.serviceRequestCompletionImage.count({ where: { imageUrl } }),
    ]);

    return requestImages + completionImages;
  }

  async hasCompetingUploadIntent(task: ClaimedMediaStorageTask) {
    if (task.operation !== MediaStorageOperation.DELETE_OBJECT) return false;

    const competing = await prisma.mediaStorageTask.findFirst({
      where: {
        id: { not: task.id },
        bucket: task.bucket,
        objectKey: task.objectKey,
        operation: MediaStorageOperation.ROLLBACK_UPLOAD,
        status: {
          in: [
            MediaStorageTaskStatus.PENDING,
            MediaStorageTaskStatus.PROCESSING,
          ],
        },
      },
      select: { id: true },
    });

    return Boolean(competing);
  }

  async renewLease(task: ClaimedMediaStorageTask, now: Date) {
    const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
    const updated = await prisma.mediaStorageTask.updateMany({
      where: {
        id: task.id,
        status: MediaStorageTaskStatus.PROCESSING,
        leaseToken: task.leaseToken,
        leaseExpiresAt: { gt: now },
      },
      data: { leaseExpiresAt },
    });

    if (updated.count === 1) {
      task.leaseExpiresAt = leaseExpiresAt;
      return true;
    }

    return false;
  }

  async finish(
    task: ClaimedMediaStorageTask,
    status: typeof MediaStorageTaskStatus.COMPLETED | typeof MediaStorageTaskStatus.CANCELED,
    now: Date,
  ) {
    const updated = await prisma.mediaStorageTask.updateMany({
      where: {
        id: task.id,
        status: MediaStorageTaskStatus.PROCESSING,
        leaseToken: task.leaseToken,
      },
      data: {
        status,
        completedAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
      },
    });

    return updated.count === 1;
  }

  async retryOrFail(
    task: ClaimedMediaStorageTask,
    errorCode: string,
    nextAttemptAt: Date | null,
  ) {
    const updated = await prisma.mediaStorageTask.updateMany({
      where: {
        id: task.id,
        status: MediaStorageTaskStatus.PROCESSING,
        leaseToken: task.leaseToken,
      },
      data: {
        status: nextAttemptAt
          ? MediaStorageTaskStatus.PENDING
          : MediaStorageTaskStatus.FAILED,
        nextAttemptAt: nextAttemptAt ?? undefined,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: errorCode,
      },
    });

    return updated.count === 1;
  }

  async failExhausted(now: Date) {
    const result = await prisma.mediaStorageTask.updateMany({
      where: {
        attemptCount: { gte: MAX_ATTEMPTS },
        OR: [
          { status: MediaStorageTaskStatus.PENDING },
          {
            status: MediaStorageTaskStatus.PROCESSING,
            OR: [
              { leaseExpiresAt: null },
              { leaseExpiresAt: { lte: now } },
            ],
          },
        ],
      },
      data: {
        status: MediaStorageTaskStatus.FAILED,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: "MAX_ATTEMPTS_EXCEEDED",
      },
    });

    return result.count;
  }
}

function sanitizedErrorCode(error: unknown) {
  const code = error instanceof ImageStorageError
    ? error.code
    : error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "UNEXPECTED";

  return code.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100) || "UNEXPECTED";
}

export function retryDelayMs(attemptCount: number, jitter = randomInt(0, 1001)) {
  const exponential = Math.min(
    MAX_BACKOFF_MS,
    BASE_BACKOFF_MS * 2 ** Math.max(0, attemptCount - 1),
  );

  return exponential + Math.max(0, Math.min(jitter, 1000));
}

export async function processClaimedMediaStorageTask(
  task: ClaimedMediaStorageTask,
  repository: MediaStorageTaskRepository,
  storage: ImageStorage,
  now = new Date(),
  clock: () => Date = () => new Date(),
) {
  try {
    if (task.bucket !== mediaStorageBucket) {
      await repository.retryOrFail(task, "BUCKET_MISMATCH", null);
      return "failed" as const;
    }

    const objectKey = validateImageObjectKey(task.objectKey, "delete");
    const imageUrl = objectKeyToImageUrlPath(objectKey);

    if (await repository.hasCompetingUploadIntent(task)) {
      const nextAttemptAt = new Date(
        now.getTime() + retryDelayMs(task.attemptCount),
      );
      const updated = await repository.retryOrFail(
        task,
        "UPLOAD_IN_PROGRESS",
        nextAttemptAt,
      );
      return updated ? "retried" as const : "lost-lease" as const;
    }

    if ((await repository.countImageReferences(imageUrl)) > 0) {
      const updated = await repository.finish(
        task,
        MediaStorageTaskStatus.CANCELED,
        now,
      );
      return updated ? "referenced" as const : "lost-lease" as const;
    }

    if (!(await repository.renewLease(task, clock()))) {
      return "lost-lease" as const;
    }

    try {
      await storage.delete(objectKey);
    } catch (error) {
      if (!(error instanceof ImageStorageError && error.code === "NOT_FOUND")) {
        throw error;
      }
    }

    const updated = await repository.finish(
      task,
      MediaStorageTaskStatus.COMPLETED,
      now,
    );
    return updated ? "completed" as const : "lost-lease" as const;
  } catch (error) {
    const terminal = task.attemptCount >= MAX_ATTEMPTS;
    const nextAttemptAt = terminal
      ? null
      : new Date(now.getTime() + retryDelayMs(task.attemptCount));
    const updated = await repository.retryOrFail(
      task,
      sanitizedErrorCode(error),
      nextAttemptAt,
    );
    if (!updated) return "lost-lease" as const;
    return terminal ? "failed" as const : "retried" as const;
  }
}

export async function runMediaStorageWorkerOnce(
  options: {
    repository?: MediaStorageTaskRepository;
    storage?: ImageStorage;
    now?: Date;
    taskIds?: string[];
    clock?: () => Date;
  } = {},
) {
  const repository = options.repository ?? new PrismaMediaStorageTaskRepository();
  const storage = options.storage ?? imageStorage;
  const now = options.now ?? new Date();
  const exhausted = await repository.failExhausted(now);
  const tasks = await repository.claim(now, options.taskIds);
  const results = await Promise.allSettled(
    tasks.map((task) =>
      processClaimedMediaStorageTask(
        task,
        repository,
        storage,
        now,
        options.clock,
      ),
    ),
  );

  return {
    claimed: tasks.length,
    exhausted,
    completed: results.filter(
      (result) => result.status === "fulfilled" && result.value === "completed",
    ).length,
    referenced: results.filter(
      (result) => result.status === "fulfilled" && result.value === "referenced",
    ).length,
    retried: results.filter(
      (result) => result.status === "fulfilled" && result.value === "retried",
    ).length,
    lostLease: results.filter(
      (result) =>
        result.status === "fulfilled" && result.value === "lost-lease",
    ).length,
    failed: results.filter(
      (result) =>
        result.status === "rejected" ||
        (result.status === "fulfilled" && result.value === "failed"),
    ).length,
  };
}

let workerTimer: ReturnType<typeof setInterval> | undefined;
let workerIsRunning = false;

async function runScheduledWorker() {
  if (workerIsRunning) return;
  workerIsRunning = true;

  try {
    const result = await runMediaStorageWorkerOnce();

    if (result.claimed > 0 || result.exhausted > 0) {
      console.log("[MediaStorage] Lote processado", result);
    }
  } catch (error) {
    reportWorkerError("media-storage", error);

    console.error("[MediaStorage] Falha no worker", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  } finally {
    workerIsRunning = false;
  }
}

export function startMediaStorageWorker() {
  if (
    env.NODE_ENV === "test" ||
    !env.MEDIA_STORAGE_WORKER_ENABLED ||
    workerTimer
  ) {
    return;
  }

  console.log("[MediaStorage] Worker iniciado", {
    intervalSeconds: WORKER_INTERVAL_MS / 1000,
  });
  void runScheduledWorker();
  workerTimer = setInterval(() => void runScheduledWorker(), WORKER_INTERVAL_MS);
  workerTimer.unref();
}

export const mediaStorageWorkerConstants = {
  BASE_BACKOFF_MS,
  BATCH_SIZE,
  LEASE_MS,
  MAX_ATTEMPTS,
  MAX_BACKOFF_MS,
};
