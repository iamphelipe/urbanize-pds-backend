import { maxUploadedImageFileSizeBytes } from "../config/uploadLimits";
import {
  imageContentTypes,
  ImageContentType,
  ImageStorageError,
  ImageStorageOperation,
} from "./imageStorage";
import { validateImageObjectKey } from "./objectKey";

export function validateUploadInput(
  objectKey: string,
  data: Buffer,
  contentType: ImageContentType,
) {
  validateImageObjectKey(objectKey, "upload");

  if (!imageContentTypes.includes(contentType)) {
    throw new ImageStorageError(
      "upload",
      "INVALID_INPUT",
      "Tipo de imagem nao permitido",
    );
  }

  const normalizedKey = objectKey.toLowerCase();
  const contentTypeMatchesExtension =
    (contentType === "image/jpeg" &&
      (normalizedKey.endsWith(".jpg") ||
        normalizedKey.endsWith(".jpeg"))) ||
    (contentType === "image/png" && normalizedKey.endsWith(".png")) ||
    (contentType === "image/webp" && normalizedKey.endsWith(".webp"));

  if (!contentTypeMatchesExtension) {
    throw new ImageStorageError(
      "upload",
      "INVALID_INPUT",
      "Tipo de imagem nao corresponde a extensao",
    );
  }

  if (data.length === 0 || data.length > maxUploadedImageFileSizeBytes) {
    throw new ImageStorageError(
      "upload",
      "INVALID_INPUT",
      "Tamanho de imagem nao permitido",
    );
  }
}

export function validateDownloadedImageSize(
  data: Buffer,
  operation: ImageStorageOperation = "download",
) {
  if (data.length > maxUploadedImageFileSizeBytes) {
    throw new ImageStorageError(
      operation,
      "PROVIDER_ERROR",
      "Imagem armazenada excede o limite permitido",
    );
  }
}
