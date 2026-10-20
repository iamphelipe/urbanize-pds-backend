import fs from "node:fs/promises";
import path from "node:path";

import {
  ImageStorage,
  ImageStorageError,
  ListImageObjectsInput,
  UploadImageInput,
} from "./imageStorage";
import {
  getImageContentTypeFromObjectKey,
  validateImageObjectKey,
} from "./objectKey";
import {
  validateDownloadedImageSize,
  validateUploadInput,
} from "./storageValidation";

function localStorageError(
  operation: "upload" | "download" | "delete" | "exists" | "list",
  error: unknown,
) {
  if (error instanceof ImageStorageError) {
    return error;
  }

  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;

  if (code === "ENOENT") {
    return new ImageStorageError(
      operation,
      "NOT_FOUND",
      "Imagem nao encontrada",
    );
  }

  if (code === "EEXIST") {
    return new ImageStorageError(
      operation,
      "ALREADY_EXISTS",
      "Imagem ja existe",
    );
  }

  return new ImageStorageError(
    operation,
    "PROVIDER_ERROR",
    "Falha no armazenamento local de imagens",
  );
}

export class LocalImageStorage implements ImageStorage {
  private readonly rootDirectory: string;

  constructor(rootDirectory: string) {
    this.rootDirectory = path.resolve(rootDirectory);
  }

  private resolveObjectPath(
    objectKey: string,
    operation: "upload" | "download" | "delete" | "exists",
  ) {
    const validatedKey = validateImageObjectKey(objectKey, operation);
    const objectPath = path.resolve(this.rootDirectory, validatedKey);
    const relativePath = path.relative(this.rootDirectory, objectPath);

    if (
      !relativePath ||
      relativePath.startsWith("..") ||
      path.isAbsolute(relativePath)
    ) {
      throw new ImageStorageError(
        operation,
        "INVALID_INPUT",
        "Chave de imagem invalida",
      );
    }

    return objectPath;
  }

  async upload(input: UploadImageInput) {
    try {
      validateUploadInput(input.objectKey, input.data, input.contentType);

      const objectPath = this.resolveObjectPath(input.objectKey, "upload");

      await fs.mkdir(path.dirname(objectPath), { recursive: true });
      await fs.writeFile(objectPath, input.data, { flag: "wx" });
    } catch (error) {
      throw localStorageError("upload", error);
    }
  }

  async download(objectKey: string) {
    try {
      const objectPath = this.resolveObjectPath(objectKey, "download");
      const data = await fs.readFile(objectPath);

      validateDownloadedImageSize(data);

      return {
        data,
        contentType: getImageContentTypeFromObjectKey(objectKey),
      };
    } catch (error) {
      throw localStorageError("download", error);
    }
  }

  async delete(objectKey: string) {
    try {
      await fs.unlink(this.resolveObjectPath(objectKey, "delete"));
    } catch (error) {
      throw localStorageError("delete", error);
    }
  }

  async exists(objectKey: string) {
    try {
      await fs.access(this.resolveObjectPath(objectKey, "exists"));
      return true;
    } catch (error) {
      const mapped = localStorageError("exists", error);

      if (mapped.code === "NOT_FOUND") {
        return false;
      }

      throw mapped;
    }
  }

  async list(input: ListImageObjectsInput = {}) {
    const prefix = input.prefix ?? "";
    const limit = Math.max(1, Math.min(input.limit ?? 100, 1000));
    const directory = prefix
      ? path.join(this.rootDirectory, "service-request-completions")
      : this.rootDirectory;

    try {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const objectKeys = entries
        .filter((entry) => entry.isFile())
        .map((entry) => `${prefix}${entry.name}`)
        .filter((objectKey) => {
          try {
            validateImageObjectKey(objectKey, "list");
            return !input.cursor || objectKey > input.cursor;
          } catch {
            return false;
          }
        })
        .sort()
        .slice(0, limit + 1);
      const pageKeys = objectKeys.slice(0, limit);
      const objects = await Promise.all(
        pageKeys.map(async (objectKey) => {
          const metadata = await fs.stat(
            this.resolveObjectPath(objectKey, "exists"),
          );

          return {
            objectKey,
            createdAt: metadata.birthtimeMs > 0
              ? metadata.birthtime
              : metadata.mtime,
          };
        }),
      );

      return {
        objects,
        nextCursor:
          objectKeys.length > limit
            ? pageKeys[pageKeys.length - 1] ?? null
            : null,
      };
    } catch (error) {
      const mapped = localStorageError("list", error);

      if (mapped.code === "NOT_FOUND") {
        return { objects: [], nextCursor: null };
      }

      throw mapped;
    }
  }
}
