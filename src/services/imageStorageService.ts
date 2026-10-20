import { imageStorage } from "../config/imageStorage";
import {
  ImageStorage,
  ImageStorageError,
  UploadImageInput,
} from "../storage/imageStorage";

function logStorageCleanupFailures(
  context: string,
  failures: PromiseRejectedResult[],
) {
  if (failures.length === 0) {
    return;
  }

  const errorCodes = failures.map(({ reason }) =>
    reason instanceof ImageStorageError ? reason.code : "UNEXPECTED",
  );

  console.error("[Urbanize image storage cleanup]", {
    context,
    failedCount: failures.length,
    errorCodes,
  });
}

export async function removeStoredImages(
  objectKeys: string[],
  context: string,
  storage: ImageStorage = imageStorage,
) {
  const uniqueObjectKeys = [...new Set(objectKeys)];
  const results = await Promise.allSettled(
    uniqueObjectKeys.map((objectKey) => storage.delete(objectKey)),
  );
  const failures = results.filter(
    (result): result is PromiseRejectedResult =>
      result.status === "rejected" &&
      !(
        result.reason instanceof ImageStorageError &&
        result.reason.code === "NOT_FOUND"
      ),
  );

  logStorageCleanupFailures(context, failures);

  return {
    attempted: uniqueObjectKeys.length,
    failed: failures.length,
  };
}

export async function uploadImagesToStorage(
  images: UploadImageInput[],
  storage: ImageStorage = imageStorage,
) {
  const uploadedObjectKeys: string[] = [];
  let attemptedObjectKey: string | null = null;

  try {
    for (const image of images) {
      attemptedObjectKey = image.objectKey;
      await storage.upload(image);
      uploadedObjectKeys.push(image.objectKey);
      attemptedObjectKey = null;
    }

    return uploadedObjectKeys;
  } catch (error) {
    const uploadOutcomeIsAmbiguous =
      attemptedObjectKey !== null &&
      !(
        error instanceof ImageStorageError &&
        (error.code === "ALREADY_EXISTS" ||
          error.code === "INVALID_INPUT")
      );
    const cleanupObjectKeys = [...uploadedObjectKeys];

    if (uploadOutcomeIsAmbiguous && attemptedObjectKey) {
      cleanupObjectKeys.push(attemptedObjectKey);
    }

    await removeStoredImages(
      cleanupObjectKeys,
      "rollback-after-upload-failure",
      storage,
    );

    throw error;
  }
}

export async function removeStoredImageAfterDatabaseCommit(
  objectKey: string,
  storage: ImageStorage = imageStorage,
) {
  return removeStoredImages(
    [objectKey],
    "delete-after-database-commit",
    storage,
  );
}
