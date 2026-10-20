import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MediaStorageOperation,
  MediaStorageTaskStatus,
} from "@prisma/client";

import { mediaStorageBucket } from "../src/services/mediaStorageTaskService";
import {
  ClaimedMediaStorageTask,
  MediaStorageTaskRepository,
  processClaimedMediaStorageTask,
  retryDelayMs,
  runMediaStorageWorkerOnce,
} from "../src/workers/mediaStorageWorker";
import {
  ImageStorage,
  ImageStorageError,
  StoredImage,
  UploadImageInput,
} from "../src/storage/imageStorage";

class FakeStorage implements ImageStorage {
  readonly objects = new Map<string, StoredImage>();
  readonly deleteAttempts: string[] = [];
  failDelete = false;

  async upload(input: UploadImageInput) {
    this.objects.set(input.objectKey, input);
  }

  async download(objectKey: string) {
    const object = this.objects.get(objectKey);
    if (!object) {
      throw new ImageStorageError("download", "NOT_FOUND", "missing");
    }
    return object;
  }

  async delete(objectKey: string) {
    this.deleteAttempts.push(objectKey);
    if (this.failDelete) {
      throw new ImageStorageError("delete", "PROVIDER_ERROR", "failure");
    }
    if (!this.objects.delete(objectKey)) {
      throw new ImageStorageError("delete", "NOT_FOUND", "missing");
    }
  }

  async exists(objectKey: string) {
    return this.objects.has(objectKey);
  }

  async list() {
    return { objects: [], nextCursor: null };
  }
}

type FakeTask = ClaimedMediaStorageTask & {
  status: MediaStorageTaskStatus;
  nextAttemptAt: Date;
};

class FakeRepository implements MediaStorageTaskRepository {
  references = 0;
  competingUpload = false;
  leaseOwned = true;
  exhausted = 0;
  readonly tasks: FakeTask[];
  readonly finishes: MediaStorageTaskStatus[] = [];
  readonly retries: Array<{ code: string; next: Date | null }> = [];

  constructor(tasks: FakeTask[]) {
    this.tasks = tasks;
  }

  async claim(now: Date, ids?: string[]) {
    const claimed: ClaimedMediaStorageTask[] = [];
    for (const task of this.tasks) {
      if (ids && !ids.includes(task.id)) continue;
      const due =
        (task.status === MediaStorageTaskStatus.PENDING &&
          task.nextAttemptAt <= now) ||
        (task.status === MediaStorageTaskStatus.PROCESSING &&
          task.leaseExpiresAt <= now);
      if (!due) continue;

      task.status = MediaStorageTaskStatus.PROCESSING;
      task.attemptCount += 1;
      task.leaseToken = `lease-${task.attemptCount}`;
      task.leaseExpiresAt = new Date(now.getTime() + 300_000);
      claimed.push({ ...task });
    }
    return claimed;
  }

  async countImageReferences() {
    return this.references;
  }

  async hasCompetingUploadIntent() {
    return this.competingUpload;
  }

  async renewLease() {
    return this.leaseOwned;
  }

  async finish(
    task: ClaimedMediaStorageTask,
    status: typeof MediaStorageTaskStatus.COMPLETED | typeof MediaStorageTaskStatus.CANCELED,
  ) {
    this.finishes.push(status);
    const stored = this.tasks.find(({ id }) => id === task.id);
    if (stored) stored.status = status;
    return true;
  }

  async retryOrFail(
    task: ClaimedMediaStorageTask,
    errorCode: string,
    nextAttemptAt: Date | null,
  ) {
    this.retries.push({ code: errorCode, next: nextAttemptAt });
    const stored = this.tasks.find(({ id }) => id === task.id);
    if (stored) {
      stored.status = nextAttemptAt
        ? MediaStorageTaskStatus.PENDING
        : MediaStorageTaskStatus.FAILED;
      if (nextAttemptAt) stored.nextAttemptAt = nextAttemptAt;
    }
    return true;
  }

  async failExhausted() {
    return this.exhausted;
  }
}

function task(
  overrides: Partial<FakeTask> = {},
): FakeTask {
  return {
    id: "task-1",
    operation: MediaStorageOperation.ROLLBACK_UPLOAD,
    bucket: mediaStorageBucket,
    objectKey: "request.jpg",
    attemptCount: 0,
    leaseToken: "",
    leaseExpiresAt: new Date(0),
    status: MediaStorageTaskStatus.PENDING,
    nextAttemptAt: new Date(0),
    ...overrides,
  };
}

describe("media storage worker", () => {
  it("cancels cleanup when either image table still references the object", async () => {
    const repository = new FakeRepository([]);
    const storage = new FakeStorage();
    const claimed = task({ attemptCount: 1, leaseToken: "lease" });
    repository.references = 1;

    assert.equal(
      await processClaimedMediaStorageTask(claimed, repository, storage),
      "referenced",
    );
    assert.deepEqual(repository.finishes, [MediaStorageTaskStatus.CANCELED]);
    assert.deepEqual(storage.deleteAttempts, []);
  });

  it("treats an absent object as a completed idempotent deletion", async () => {
    const repository = new FakeRepository([]);
    const storage = new FakeStorage();

    assert.equal(
      await processClaimedMediaStorageTask(
        task({ attemptCount: 1, leaseToken: "lease" }),
        repository,
        storage,
      ),
      "completed",
    );
    assert.deepEqual(repository.finishes, [MediaStorageTaskStatus.COMPLETED]);
  });

  it("retries provider failures and moves exhausted work to intervention", async () => {
    const storage = new FakeStorage();
    storage.failDelete = true;
    const retryRepository = new FakeRepository([]);

    assert.equal(
      await processClaimedMediaStorageTask(
        task({ attemptCount: 1, leaseToken: "lease" }),
        retryRepository,
        storage,
        new Date(0),
      ),
      "retried",
    );
    assert.equal(retryRepository.retries[0].code, "PROVIDER_ERROR");
    assert.ok(retryRepository.retries[0].next);

    const exhaustedRepository = new FakeRepository([]);
    assert.equal(
      await processClaimedMediaStorageTask(
        task({ attemptCount: 8, leaseToken: "lease" }),
        exhaustedRepository,
        storage,
      ),
      "failed",
    );
    assert.equal(exhaustedRepository.retries[0].next, null);
    assert.equal(retryDelayMs(1, 0), 30_000);
    assert.equal(retryDelayMs(8, 0), 3_840_000);
  });

  it("recovers an expired lease and allows only one concurrent claim", async () => {
    const expired = task({
      status: MediaStorageTaskStatus.PROCESSING,
      leaseExpiresAt: new Date(1_000),
    });
    const repository = new FakeRepository([expired]);
    const now = new Date(2_000);
    const [first, second] = await Promise.all([
      repository.claim(now),
      repository.claim(now),
    ]);

    assert.equal(first.length + second.length, 1);
    assert.equal(expired.attemptCount, 1);
  });

  it("does not delete after ownership of the lease is lost", async () => {
    const repository = new FakeRepository([]);
    const storage = new FakeStorage();
    const claimed = task({ attemptCount: 1, leaseToken: "stale-lease" });
    repository.leaseOwned = false;
    storage.objects.set(claimed.objectKey, {
      data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      contentType: "image/jpeg",
    });

    assert.equal(
      await processClaimedMediaStorageTask(claimed, repository, storage),
      "lost-lease",
    );
    assert.deepEqual(storage.deleteAttempts, []);
    assert.equal(storage.objects.has(claimed.objectKey), true);
  });

  it("processes independent tasks with allSettled semantics", async () => {
    const repository = new FakeRepository([
      task({ id: "one" }),
      task({ id: "two", objectKey: "two.jpg" }),
    ]);
    const storage = new FakeStorage();
    const result = await runMediaStorageWorkerOnce({
      repository,
      storage,
      now: new Date(1),
    });

    assert.equal(result.claimed, 2);
    assert.equal(result.completed, 2);
  });
});
