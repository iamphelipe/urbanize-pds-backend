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

type Fetch = typeof fetch;

interface SupabaseImageStorageOptions {
  projectUrl: string;
  secretKey: string;
  bucket: string;
  fetchImplementation?: Fetch;
}

const bucketNamePattern = /^[a-z0-9][a-z0-9._-]{0,62}$/;

function validateProjectUrl(projectUrl: string) {
  const parsedUrl = new URL(projectUrl);

  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.search ||
    parsedUrl.hash ||
    (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "")
  ) {
    throw new Error("SUPABASE_URL deve ser uma origem HTTPS valida");
  }

  return parsedUrl.origin;
}

function encodeObjectKey(
  objectKey: string,
  operation: "upload" | "download" | "delete" | "exists" | "list",
) {
  return validateImageObjectKey(objectKey, operation)
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

function providerError(
  operation: "upload" | "download" | "delete" | "exists" | "list",
  statusCode: number,
) {
  if (statusCode === 404) {
    return new ImageStorageError(
      operation,
      "NOT_FOUND",
      "Imagem nao encontrada no armazenamento",
      statusCode,
    );
  }

  if (statusCode === 409) {
    return new ImageStorageError(
      operation,
      "ALREADY_EXISTS",
      "Imagem ja existe no armazenamento",
      statusCode,
    );
  }

  return new ImageStorageError(
    operation,
    "PROVIDER_ERROR",
    "Falha no provedor de armazenamento de imagens",
    statusCode,
  );
}

export class SupabaseImageStorage implements ImageStorage {
  private readonly projectUrl: string;
  private readonly secretKey: string;
  private readonly bucket: string;
  private readonly fetchImplementation: Fetch;

  constructor(options: SupabaseImageStorageOptions) {
    if (!options.secretKey.trim()) {
      throw new Error("Credencial server-side do Supabase e obrigatoria");
    }

    if (!bucketNamePattern.test(options.bucket)) {
      throw new Error("Nome do bucket do Supabase e invalido");
    }

    this.projectUrl = validateProjectUrl(options.projectUrl);
    this.secretKey = options.secretKey;
    this.bucket = options.bucket;
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  private authorizationHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      apikey: this.secretKey,
    };

    if (!this.secretKey.startsWith("sb_secret_")) {
      headers.Authorization = `Bearer ${this.secretKey}`;
    }

    return headers;
  }

  private async request(
    operation: "upload" | "download" | "delete" | "exists" | "list",
    url: string,
    init: RequestInit,
  ) {
    try {
      const response = await this.fetchImplementation(url, init);

      if (!response.ok) {
        throw providerError(operation, response.status);
      }

      return response;
    } catch (error) {
      if (error instanceof ImageStorageError) {
        throw error;
      }

      throw new ImageStorageError(
        operation,
        "PROVIDER_UNAVAILABLE",
        "Provedor de armazenamento de imagens indisponivel",
      );
    }
  }

  async upload(input: UploadImageInput) {
    validateUploadInput(input.objectKey, input.data, input.contentType);

    const objectKey = encodeObjectKey(input.objectKey, "upload");

    await this.request(
      "upload",
      `${this.projectUrl}/storage/v1/object/${this.bucket}/${objectKey}`,
      {
        method: "POST",
        headers: {
          ...this.authorizationHeaders(),
          "Content-Type": input.contentType,
          "x-upsert": "false",
        },
        body: new Uint8Array(input.data),
      },
    );
  }

  async download(objectKey: string) {
    const encodedKey = encodeObjectKey(objectKey, "download");
    const response = await this.request(
      "download",
      `${this.projectUrl}/storage/v1/object/${this.bucket}/${encodedKey}`,
      {
        method: "GET",
        headers: this.authorizationHeaders(),
      },
    );
    const data = Buffer.from(await response.arrayBuffer());

    validateDownloadedImageSize(data);

    return {
      data,
      contentType: getImageContentTypeFromObjectKey(objectKey),
    };
  }

  async delete(objectKey: string) {
    const validatedKey = validateImageObjectKey(objectKey, "delete");

    await this.request(
      "delete",
      `${this.projectUrl}/storage/v1/object/${this.bucket}`,
      {
        method: "DELETE",
        headers: {
          ...this.authorizationHeaders(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prefixes: [validatedKey] }),
      },
    );
  }

  async exists(objectKey: string) {
    const encodedKey = encodeObjectKey(objectKey, "exists");

    try {
      await this.request(
        "exists",
        `${this.projectUrl}/storage/v1/object/${this.bucket}/${encodedKey}`,
        {
          method: "HEAD",
          headers: this.authorizationHeaders(),
        },
      );
      return true;
    } catch (error) {
      if (
        error instanceof ImageStorageError &&
        (error.statusCode === 400 || error.statusCode === 404)
      ) {
        return false;
      }

      throw error;
    }
  }

  async list(input: ListImageObjectsInput = {}) {
    const prefix = input.prefix ?? "";
    const limit = Math.max(1, Math.min(input.limit ?? 100, 1000));
    const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;

    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new ImageStorageError(
        "list",
        "INVALID_INPUT",
        "Cursor de listagem invalido",
      );
    }

    const response = await this.request(
      "list",
      `${this.projectUrl}/storage/v1/object/list/${this.bucket}`,
      {
        method: "POST",
        headers: {
          ...this.authorizationHeaders(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          prefix: prefix.replace(/\/$/, ""),
          limit,
          offset,
          sortBy: { column: "name", order: "asc" },
        }),
      },
    );
    const payload: unknown = await response.json();

    if (!Array.isArray(payload)) {
      throw new ImageStorageError(
        "list",
        "PROVIDER_ERROR",
        "Resposta invalida do provedor de armazenamento de imagens",
      );
    }

    const objects = payload.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || !("name" in entry)) {
        return [];
      }

      const name = typeof entry.name === "string" ? entry.name : "";
      const objectKey = prefix && !name.startsWith(prefix)
        ? `${prefix}${name}`
        : name;

      try {
        validateImageObjectKey(objectKey, "list");
      } catch {
        return [];
      }

      const createdAtValue =
        "created_at" in entry && typeof entry.created_at === "string"
          ? entry.created_at
          : null;
      const createdAt = createdAtValue ? new Date(createdAtValue) : new Date(0);

      return Number.isNaN(createdAt.getTime())
        ? []
        : [{ objectKey, createdAt }];
    });

    return {
      objects,
      nextCursor: payload.length === limit ? String(offset + limit) : null,
    };
  }
}
