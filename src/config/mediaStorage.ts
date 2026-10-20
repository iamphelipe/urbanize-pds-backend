import fs from "node:fs";
import path from "node:path";

import { AppError } from "../errors/AppError";
import { env } from "./env";

export const uploadsUrlPrefix = "/uploads/";
export const completionUploadsUrlPrefix =
  "/uploads/service-request-completions/";

export const uploadsDirectory = path.resolve(
  process.cwd(),
  env.UPLOADS_DIR,
);

export const completionUploadsDirectory = path.join(
  uploadsDirectory,
  "service-request-completions",
);

export const temporaryUploadsDirectory = path.resolve(
  process.cwd(),
  env.TEMP_UPLOADS_DIR,
);

export const temporaryServiceRequestUploadsDirectory = path.join(
  temporaryUploadsDirectory,
  "service-requests",
);

export const temporaryCompletionUploadsDirectory = path.join(
  temporaryUploadsDirectory,
  "service-request-completions",
);

export function ensureMediaStorageDirectories() {
  if (env.IMAGE_STORAGE_PROVIDER === "local") {
    fs.mkdirSync(uploadsDirectory, { recursive: true });
    fs.mkdirSync(completionUploadsDirectory, { recursive: true });
  }

  fs.mkdirSync(temporaryServiceRequestUploadsDirectory, {
    recursive: true,
  });
  fs.mkdirSync(temporaryCompletionUploadsDirectory, {
    recursive: true,
  });
}

export function buildServiceRequestImageUrl(fileName: string) {
  return `${uploadsUrlPrefix}${fileName}`;
}

export function buildCompletionImageUrl(fileName: string) {
  return `${completionUploadsUrlPrefix}${fileName}`;
}

export function resolveUploadedFilePath(imageUrl: string) {
  if (!imageUrl.startsWith(uploadsUrlPrefix)) {
    throw new AppError(404, "Imagem não encontrada");
  }

  const relativePath = imageUrl.slice(uploadsUrlPrefix.length);

  if (
    !relativePath ||
    relativePath.includes("\0") ||
    relativePath.includes("\\") ||
    relativePath.split("/").includes("..") ||
    path.isAbsolute(relativePath)
  ) {
    throw new AppError(404, "Imagem não encontrada");
  }

  const filePath = path.resolve(uploadsDirectory, relativePath);
  const relativeToUploads = path.relative(uploadsDirectory, filePath);

  if (
    relativeToUploads === "" ||
    relativeToUploads.startsWith("..") ||
    path.isAbsolute(relativeToUploads)
  ) {
    throw new AppError(404, "Imagem não encontrada");
  }

  return filePath;
}
