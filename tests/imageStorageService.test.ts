import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  removeStoredImageAfterDatabaseCommit,
  removeStoredImages,
  uploadImagesToStorage,
} from "../src/services/imageStorageService";
import {
  ImageStorage,
  ImageStorageError,
  StoredImage,
  UploadImageInput,
} from "../src/storage/imageStorage";

class FakeImageStorage implements ImageStorage {
  readonly objects = new Map<string, StoredImage>();
  readonly uploadAttempts: string[] = [];
  readonly deleteAttempts: string[] = [];
  failUploadFor?: string;
  failDeleteFor?: string;

  async upload(input: UploadImageInput) {
    this.uploadAttempts.push(input.objectKey);

    if (input.objectKey === this.failUploadFor) {
      throw new ImageStorageError(
        "upload",
        "PROVIDER_ERROR",
        "synthetic upload failure",
      );
    }

    this.objects.set(input.objectKey, {
      data: input.data,
      contentType: input.contentType,
    });
  }

  async download(objectKey: string) {
    const image = this.objects.get(objectKey);

    if (!image) {
      throw new ImageStorageError(
        "download",
        "NOT_FOUND",
        "synthetic missing object",
      );
    }

    return image;
  }

  async delete(objectKey: string) {
    this.deleteAttempts.push(objectKey);

    if (objectKey === this.failDeleteFor) {
      throw new ImageStorageError(
        "delete",
        "PROVIDER_ERROR",
        "synthetic delete failure",
      );
    }

    if (!this.objects.delete(objectKey)) {
      throw new ImageStorageError(
        "delete",
        "NOT_FOUND",
        "synthetic missing object",
      );
    }
  }

  async exists(objectKey: string) {
    return this.objects.has(objectKey);
  }

  async list() {
    return {
      objects: [...this.objects.keys()].sort().map((objectKey) => ({
        objectKey,
        createdAt: new Date(0),
      })),
      nextCursor: null,
    };
  }
}

function image(objectKey: string): UploadImageInput {
  return {
    objectKey,
    data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    contentType: "image/jpeg",
  };
}

describe("image storage orchestration", () => {
  it("returns all uploaded keys after successful uploads", async () => {
    const storage = new FakeImageStorage();
    const images = [image("one.jpg"), image("two.jpg")];

    assert.deepEqual(
      await uploadImagesToStorage(images, storage),
      ["one.jpg", "two.jpg"],
    );
    assert.deepEqual([...storage.objects.keys()], ["one.jpg", "two.jpg"]);
  });

  it("removes earlier objects after a partial multi-upload failure", async () => {
    const storage = new FakeImageStorage();
    const originalError = new ImageStorageError(
      "upload",
      "PROVIDER_ERROR",
      "original provider failure",
    );

    storage.upload = async (input) => {
      storage.uploadAttempts.push(input.objectKey);

      if (input.objectKey === "two.jpg") {
        throw originalError;
      }

      storage.objects.set(input.objectKey, input);
    };

    await assert.rejects(
      uploadImagesToStorage(
        [image("one.jpg"), image("two.jpg"), image("three.jpg")],
        storage,
      ),
      (error) => error === originalError,
    );

    assert.deepEqual(storage.uploadAttempts, ["one.jpg", "two.jpg"]);
    assert.deepEqual(storage.deleteAttempts, ["one.jpg", "two.jpg"]);
    assert.equal(storage.objects.size, 0);
  });

  it("does not mask the original error when rollback deletion also fails", async () => {
    const storage = new FakeImageStorage();
    const originalError = new ImageStorageError(
      "upload",
      "PROVIDER_ERROR",
      "original provider failure",
    );
    const originalConsoleError = console.error;
    const logCalls: unknown[][] = [];

    storage.failDeleteFor = "one.jpg";
    storage.upload = async (input) => {
      if (input.objectKey === "two.jpg") {
        throw originalError;
      }

      storage.objects.set(input.objectKey, input);
    };
    console.error = (...args: unknown[]) => {
      logCalls.push(args);
    };

    try {
      await assert.rejects(
        uploadImagesToStorage(
          [image("one.jpg"), image("two.jpg")],
          storage,
        ),
        (error) => error === originalError,
      );
    } finally {
      console.error = originalConsoleError;
    }

    assert.equal(storage.objects.has("one.jpg"), true);
    assert.equal(logCalls.length, 1);
    assert.equal(JSON.stringify(logCalls).includes("server-secret"), false);
  });

  it("treats missing objects as deleted and reports post-commit failures", async () => {
    const storage = new FakeImageStorage();
    const missing = await removeStoredImages(
      ["missing.jpg"],
      "test-missing",
      storage,
    );

    assert.deepEqual(missing, { attempted: 1, failed: 0 });

    storage.objects.set("persisted.jpg", image("persisted.jpg"));
    storage.failDeleteFor = "persisted.jpg";

    const originalConsoleError = console.error;
    console.error = () => undefined;

    try {
      assert.deepEqual(
        await removeStoredImageAfterDatabaseCommit(
          "persisted.jpg",
          storage,
        ),
        { attempted: 1, failed: 1 },
      );
    } finally {
      console.error = originalConsoleError;
    }

    assert.equal(storage.objects.has("persisted.jpg"), true);
  });
});
