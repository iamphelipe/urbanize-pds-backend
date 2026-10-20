import {
  ImageStorageError,
  ImageStorageOperation,
} from "./imageStorage";

const uploadsUrlPrefix = "/uploads/";
const completionObjectPrefix = "service-request-completions/";
const supportedImageFileNamePattern =
  /^[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp)$/i;

function invalidObjectKey(operation: ImageStorageOperation): never {
  throw new ImageStorageError(
    operation,
    "INVALID_INPUT",
    "Chave de imagem invalida",
  );
}

export function validateImageObjectKey(
  objectKey: string,
  operation: ImageStorageOperation = "download",
): string {
  if (
    !objectKey ||
    objectKey.includes("\0") ||
    objectKey.includes("\\") ||
    objectKey.includes("%") ||
    objectKey.includes("?") ||
    objectKey.includes("#") ||
    objectKey.startsWith("/") ||
    objectKey.includes(":")
  ) {
    return invalidObjectKey(operation);
  }

  const fileName = objectKey.startsWith(completionObjectPrefix)
    ? objectKey.slice(completionObjectPrefix.length)
    : objectKey;

  if (
    !fileName ||
    fileName.includes("/") ||
    !supportedImageFileNamePattern.test(fileName)
  ) {
    return invalidObjectKey(operation);
  }

  return objectKey;
}

export function imageUrlPathToObjectKey(imageUrlPath: string): string {
  if (!imageUrlPath.startsWith(uploadsUrlPrefix)) {
    return invalidObjectKey("download");
  }

  return validateImageObjectKey(
    imageUrlPath.slice(uploadsUrlPrefix.length),
  );
}

export function objectKeyToImageUrlPath(objectKey: string): string {
  return `${uploadsUrlPrefix}${validateImageObjectKey(objectKey)}`;
}

export function serviceRequestImageUrlToObjectKey(
  imageUrlPath: string,
): string {
  const objectKey = imageUrlPathToObjectKey(imageUrlPath);

  if (objectKey.includes("/")) {
    return invalidObjectKey("delete");
  }

  return objectKey;
}

export function getImageContentTypeFromObjectKey(objectKey: string) {
  const validatedKey = validateImageObjectKey(objectKey).toLowerCase();

  if (validatedKey.endsWith(".png")) {
    return "image/png" as const;
  }

  if (validatedKey.endsWith(".webp")) {
    return "image/webp" as const;
  }

  return "image/jpeg" as const;
}
