import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import {
  MediaStorageOperation,
  MediaStorageTaskStatus,
} from "@prisma/client";

import { prisma } from "../src/lib/prisma";
import {
  cancelUploadRollbackTasks,
  createUploadRollbackTasks,
  makeRollbackTasksDueNow,
  mediaStorageBucket,
} from "../src/services/mediaStorageTaskService";
import {
  mediaStorageWorkerConstants,
  PrismaMediaStorageTaskRepository,
  processClaimedMediaStorageTask,
  runMediaStorageWorkerOnce,
} from "../src/workers/mediaStorageWorker";
import {
  mediaStorageReconciliationConstants,
  reconcileMediaStoragePage,
} from "../src/services/mediaStorageReconciliationService";
import {
  ImageStorage,
  ImageStorageError,
  ListImageObjectsInput,
  StoredImage,
  UploadImageInput,
} from "../src/storage/imageStorage";

const requestIds: string[] = [];
const userIds: string[] = [];

async function createRequest(imageUrl?: string) {
  const request = await prisma.serviceRequest.create({
    data: {
      description: "Teste isolado da outbox de mídia",
      latitude: -23.55,
      longitude: -46.63,
      street: "Rua de Teste",
      district: "Centro",
      city: "cidade teste",
      state: "SP",
      images: imageUrl ? { create: { imageUrl } } : undefined,
    },
  });
  requestIds.push(request.id);
  return request;
}

class ReconciliationStorage implements ImageStorage {
  deleteAttempts = 0;

  async upload(_input: UploadImageInput) {}

  async download(): Promise<StoredImage> {
    throw new ImageStorageError("download", "NOT_FOUND", "missing");
  }

  async delete() {
    this.deleteAttempts += 1;
  }

  async exists() {
    return false;
  }

  async list(input: ListImageObjectsInput = {}) {
    return {
      objects:
        (input.prefix ?? "") === ""
          ? [
              {
                objectKey: "unreferenced-reconciliation.jpg",
                createdAt: new Date(0),
              },
            ]
          : [],
      nextCursor: null,
    };
  }
}

afterEach(async () => {
  if (requestIds.length > 0) {
    const ids = requestIds.splice(0);
    await prisma.serviceRequestCompletionImage.deleteMany({
      where: { completion: { serviceRequestId: { in: ids } } },
    });
    await prisma.serviceRequestCompletion.deleteMany({
      where: { serviceRequestId: { in: ids } },
    });
    await prisma.serviceRequestImage.deleteMany({
      where: { serviceRequestId: { in: ids } },
    });
    await prisma.serviceRequestHistory.deleteMany({
      where: { serviceRequestId: { in: ids } },
    });
    await prisma.serviceRequest.deleteMany({
      where: { id: { in: ids } },
    });
  }
  if (userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  }
  await prisma.mediaStorageTask.deleteMany({});
  await prisma.mediaStorageOrphanObservation.deleteMany({});
});

describe("media storage durable outbox", () => {
  it("creates the outbox tables with RLS and the active-object constraint", async () => {
    const tables = await prisma.$queryRaw<
      Array<{ tableName: string; rlsEnabled: boolean }>
    >`
      SELECT
        c.relname::text AS "tableName",
        c.relrowsecurity AS "rlsEnabled"
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema()
        AND c.relname IN (
          'media_storage_tasks',
          'media_storage_orphan_observations'
        )
      ORDER BY c.relname
    `;
    const indexes = await prisma.$queryRaw<
      Array<{ indexName: string; indexDefinition: string }>
    >`
      SELECT
        indexname::text AS "indexName",
        indexdef::text AS "indexDefinition"
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND indexname = 'media_storage_tasks_active_object_key'
    `;

    assert.deepEqual(
      tables.map(({ tableName, rlsEnabled }) => ({ tableName, rlsEnabled })),
      [
        {
          tableName: "media_storage_orphan_observations",
          rlsEnabled: true,
        },
        { tableName: "media_storage_tasks", rlsEnabled: true },
      ],
    );
    assert.equal(indexes.length, 1);
    assert.match(indexes[0].indexDefinition, /\(bucket, "objectKey"\)/);
    assert.doesNotMatch(indexes[0].indexDefinition, /"operation"/);
    assert.match(indexes[0].indexDefinition, /PENDING.*PROCESSING/);
  });

  it("cancels rollback intentions in the same transaction as request images", async () => {
    const objectKey = `${randomUUID()}.jpg`;
    const imageUrl = `/uploads/${objectKey}`;
    const [taskId] = await createUploadRollbackTasks([objectKey]);

    await prisma.$transaction(async (tx) => {
      const request = await tx.serviceRequest.create({
        data: {
          description: "Commit com imagem",
          latitude: -23.55,
          longitude: -46.63,
          street: "Rua de Teste",
          district: "Centro",
          city: "cidade teste",
          state: "SP",
          images: { create: { imageUrl } },
        },
      });
      requestIds.push(request.id);
      await cancelUploadRollbackTasks(tx, [taskId], [imageUrl]);
    });

    const task = await prisma.mediaStorageTask.findUniqueOrThrow({
      where: { id: taskId },
    });
    assert.equal(task.status, MediaStorageTaskStatus.CANCELED);
  });

  it("keeps the rollback task pending when the image transaction fails", async () => {
    const objectKey = `${randomUUID()}.jpg`;
    const imageUrl = `/uploads/${objectKey}`;
    const [taskId] = await createUploadRollbackTasks([objectKey]);

    await assert.rejects(
      prisma.$transaction(async (tx) => {
        const request = await tx.serviceRequest.create({
          data: {
            description: "Rollback com imagem",
            latitude: -23.55,
            longitude: -46.63,
            street: "Rua de Teste",
            district: "Centro",
            city: "cidade teste",
            state: "SP",
            images: { create: { imageUrl } },
          },
        });
        await cancelUploadRollbackTasks(tx, [taskId], [imageUrl]);
        requestIds.push(request.id);
        throw new Error("synthetic transaction failure");
      }),
      /synthetic transaction failure/,
    );

    const task = await prisma.mediaStorageTask.findUniqueOrThrow({
      where: { id: taskId },
    });
    assert.equal(task.status, MediaStorageTaskStatus.PENDING);
    assert.equal(
      await prisma.serviceRequestImage.count({ where: { imageUrl } }),
      0,
    );
  });

  it("claims due work atomically across concurrent workers", async () => {
    const task = await prisma.mediaStorageTask.create({
      data: {
        operation: MediaStorageOperation.ROLLBACK_UPLOAD,
        bucket: mediaStorageBucket,
        objectKey: `${randomUUID()}.jpg`,
        nextAttemptAt: new Date(0),
      },
    });
    const firstRepository = new PrismaMediaStorageTaskRepository();
    const secondRepository = new PrismaMediaStorageTaskRepository();
    const now = new Date();
    const [first, second] = await Promise.all([
      firstRepository.claim(now, [task.id]),
      secondRepository.claim(now, [task.id]),
    ]);

    assert.equal(first.length + second.length, 1);
  });

  it("does not allow concurrent active operations for the same object", async () => {
    const objectKey = `${randomUUID()}.jpg`;
    await prisma.mediaStorageTask.create({
      data: {
        operation: MediaStorageOperation.DELETE_OBJECT,
        bucket: mediaStorageBucket,
        objectKey,
      },
    });

    await assert.rejects(
      createUploadRollbackTasks([objectKey]),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002",
    );
  });

  it("recovers an expired lease", async () => {
    const task = await prisma.mediaStorageTask.create({
      data: {
        operation: MediaStorageOperation.ROLLBACK_UPLOAD,
        status: MediaStorageTaskStatus.PROCESSING,
        bucket: mediaStorageBucket,
        objectKey: `${randomUUID()}.jpg`,
        attemptCount: 1,
        nextAttemptAt: new Date(0),
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(0),
      },
    });
    const repository = new PrismaMediaStorageTaskRepository();
    const claimed = await repository.claim(new Date(), [task.id]);

    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].attemptCount, 2);
    assert.notEqual(claimed[0].leaseToken, task.leaseToken);
  });

  it("recovers PROCESSING tasks whose lease is missing", async () => {
    const task = await prisma.mediaStorageTask.create({
      data: {
        operation: MediaStorageOperation.ROLLBACK_UPLOAD,
        status: MediaStorageTaskStatus.PROCESSING,
        bucket: mediaStorageBucket,
        objectKey: `${randomUUID()}.jpg`,
        attemptCount: 1,
        nextAttemptAt: new Date(0),
        leaseToken: randomUUID(),
        leaseExpiresAt: null,
      },
    });
    const repository = new PrismaMediaStorageTaskRepository();
    const claimed = await repository.claim(new Date(), [task.id]);

    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].attemptCount, 2);
  });

  it("prevents a stale worker from deleting after lease recovery", async () => {
    const storedTask = await prisma.mediaStorageTask.create({
      data: {
        operation: MediaStorageOperation.ROLLBACK_UPLOAD,
        bucket: mediaStorageBucket,
        objectKey: `${randomUUID()}.jpg`,
        nextAttemptAt: new Date(0),
      },
    });
    const firstRepository = new PrismaMediaStorageTaskRepository();
    const secondRepository = new PrismaMediaStorageTaskRepository();
    const firstNow = new Date("2026-09-23T12:00:00.000Z");
    const [staleClaim] = await firstRepository.claim(firstNow, [storedTask.id]);
    const recoveryNow = new Date(
      firstNow.getTime() + mediaStorageWorkerConstants.LEASE_MS + 1,
    );
    const [recoveredClaim] = await secondRepository.claim(
      recoveryNow,
      [storedTask.id],
    );
    const storage = new ReconciliationStorage();

    assert.ok(staleClaim);
    assert.ok(recoveredClaim);
    assert.equal(
      await processClaimedMediaStorageTask(
        staleClaim,
        firstRepository,
        storage,
        recoveryNow,
        () => recoveryNow,
      ),
      "lost-lease",
    );
    assert.equal(storage.deleteAttempts, 0);

    const persisted = await prisma.mediaStorageTask.findUniqueOrThrow({
      where: { id: storedTask.id },
    });
    assert.equal(persisted.leaseToken, recoveredClaim.leaseToken);
    assert.equal(persisted.status, MediaStorageTaskStatus.PROCESSING);
  });

  it("never deletes an object referenced by a completion image", async () => {
    const objectKey = `service-request-completions/${randomUUID()}.jpg`;
    const imageUrl = `/uploads/${objectKey}`;
    const executor = await prisma.user.create({
      data: {
        name: "Executor Outbox",
        email: `${randomUUID()}@example.test`,
        cpf: randomUUID(),
        role: "EXECUTOR",
      },
    });
    userIds.push(executor.id);
    const request = await createRequest();
    await prisma.serviceRequestCompletion.create({
      data: {
        serviceRequestId: request.id,
        executorId: executor.id,
        images: { create: { imageUrl } },
      },
    });
    const [taskId] = await createUploadRollbackTasks([objectKey]);
    await makeRollbackTasksDueNow([taskId]);

    const result = await runMediaStorageWorkerOnce({ taskIds: [taskId] });
    const task = await prisma.mediaStorageTask.findUniqueOrThrow({
      where: { id: taskId },
    });

    assert.equal(result.referenced, 1);
    assert.equal(task.status, MediaStorageTaskStatus.CANCELED);
  });

  it("reconciles missing records and requires a later orphan confirmation", async () => {
    const missingUrl = `/uploads/${randomUUID()}.jpg`;
    const request = await createRequest(missingUrl);
    const image = await prisma.serviceRequestImage.findFirstOrThrow({
      where: { serviceRequestId: request.id },
    });
    const storage = new ReconciliationStorage();
    const firstNow = new Date("2026-09-23T12:00:00.000Z");
    const first = await reconcileMediaStoragePage({
      storage,
      now: firstNow,
      limit: 500,
    });

    assert.ok(
      first.missingDatabaseObjects.some(
        ({ recordId }) => recordId === image.id,
      ),
    );
    assert.equal(first.orphanCandidates[0]?.confirmed, false);

    const second = await reconcileMediaStoragePage({
      storage,
      now: new Date(
        firstNow.getTime() +
          mediaStorageReconciliationConstants.CONFIRMATION_INTERVAL_MS +
          1,
      ),
      limit: 500,
    });

    assert.equal(second.orphanCandidates[0]?.confirmed, true);
    assert.equal(second.orphanCandidates[0]?.observationCount, 2);
    assert.equal(storage.deleteAttempts, 0);
  });
});
