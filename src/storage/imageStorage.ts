export const imageContentTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type ImageContentType = (typeof imageContentTypes)[number];

export interface StoredImage {
  data: Buffer;
  contentType: ImageContentType;
}

export interface UploadImageInput extends StoredImage {
  objectKey: string;
}

export interface StoredImageObject {
  objectKey: string;
  createdAt: Date;
}

export interface ListImageObjectsInput {
  prefix?: "" | "service-request-completions/";
  cursor?: string;
  limit?: number;
}

export interface ListImageObjectsResult {
  objects: StoredImageObject[];
  nextCursor: string | null;
}

export interface ImageStorage {
  upload(input: UploadImageInput): Promise<void>;
  download(objectKey: string): Promise<StoredImage>;
  delete(objectKey: string): Promise<void>;
  exists(objectKey: string): Promise<boolean>;
  list(input?: ListImageObjectsInput): Promise<ListImageObjectsResult>;
}

export type ImageStorageOperation =
  | "upload"
  | "download"
  | "delete"
  | "exists"
  | "list";

export type ImageStorageErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_ERROR";

export class ImageStorageError extends Error {
  constructor(
    public readonly operation: ImageStorageOperation,
    public readonly code: ImageStorageErrorCode,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = "ImageStorageError";

    Object.setPrototypeOf(this, new.target.prototype);
  }
}
