import {
  MediaStorageOperation,
  MediaStorageTaskStatus,
  Prisma,
} from "@prisma/client";

import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import {
  imageUrlPathToObjectKey,
  validateImageObjectKey,
} from "../storage/objectKey";

export const mediaStorageBucket = env.SUPABASE_STORAGE_BUCKET;

function uniqueValidatedKeys(objectKeys: string[]) {
  return [...new Set(objectKeys.map((key) => validateImageObjectKey(key)))];
}

export async function createUploadRollbackTasks(objectKeys: string[]) {
  const keys = uniqueValidatedKeys(objectKeys);

  if (keys.length !== objectKeys.length) {
    throw new Error("Cada upload deve possuir uma chave de objeto unica");
  }

  const nextAttemptAt = new Date(
    Date.now() + env.MEDIA_STORAGE_UPLOAD_GRACE_SECONDS * 1000,
  );
  const tasks = await prisma.$transaction(
    keys.map((objectKey) =>
      prisma.mediaStorageTask.create({
        data: {
          operation: MediaStorageOperation.ROLLBACK_UPLOAD,
          bucket: mediaStorageBucket,
          objectKey,
          nextAttemptAt,
        },
        select: { id: true },
      }),
    ),
  );

  return tasks.map(({ id }) => id);
}

export async function cancelUploadRollbackTasks(
  tx: Prisma.TransactionClient,
  taskIds: string[] | undefined,
  imageUrls: string[],
) {
  if (!taskIds || taskIds.length === 0) {
    return;
  }

  if (taskIds.length !== imageUrls.length) {
    throw new Error("Intencoes de upload incompletas");
  }

  const objectKeys = uniqueValidatedKeys(
    imageUrls.map((imageUrl) => imageUrlPathToObjectKey(imageUrl)),
  );

  if (objectKeys.length !== taskIds.length) {
    throw new Error("Referencias de upload invalidas");
  }

  const updated = await tx.mediaStorageTask.updateMany({
    where: {
      id: { in: taskIds },
      bucket: mediaStorageBucket,
      operation: MediaStorageOperation.ROLLBACK_UPLOAD,
      status: MediaStorageTaskStatus.PENDING,
      objectKey: { in: objectKeys },
    },
    data: {
      status: MediaStorageTaskStatus.CANCELED,
      completedAt: new Date(),
      leaseToken: null,
      leaseExpiresAt: null,
      lastErrorCode: null,
    },
  });

  if (updated.count !== taskIds.length) {
    throw new Error("Nao foi possivel finalizar todas as intencoes de upload");
  }
}

export async function makeRollbackTasksDueNow(taskIds: string[]) {
  if (taskIds.length === 0) return;

  await prisma.mediaStorageTask.updateMany({
    where: {
      id: { in: taskIds },
      bucket: mediaStorageBucket,
      operation: MediaStorageOperation.ROLLBACK_UPLOAD,
      status: MediaStorageTaskStatus.PENDING,
    },
    data: {
      nextAttemptAt: new Date(),
    },
  });
}

export async function createDeleteObjectTask(
  tx: Prisma.TransactionClient,
  objectKey: string,
) {
  return tx.mediaStorageTask.create({
    data: {
      operation: MediaStorageOperation.DELETE_OBJECT,
      bucket: mediaStorageBucket,
      objectKey: validateImageObjectKey(objectKey, "delete"),
      nextAttemptAt: new Date(),
    },
    select: { id: true },
  });
}
