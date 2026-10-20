import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

import {
  MAX_UPLOAD_IMAGE_PIXELS,
  maxUploadedImageFileSizeBytes,
} from "../config/uploadLimits";
import { ImageContentType } from "../storage/imageStorage";

type OutputFormat = "jpeg" | "png" | "webp";

const outputFormatByExtension = new Map<string, OutputFormat>([
  [".jpg", "jpeg"],
  [".jpeg", "jpeg"],
  [".png", "png"],
  [".webp", "webp"],
]);

function getOutputFormat(fileName: string) {
  const extension = path.extname(fileName).toLowerCase();
  const format = outputFormatByExtension.get(extension);

  if (!format) {
    throw new Error("Tipo de arquivo invalido");
  }

  return format;
}

function getContentType(format: OutputFormat): ImageContentType {
  if (format === "jpeg") {
    return "image/jpeg";
  }

  return `image/${format}`;
}

function resolveFinalUploadPath(finalDirectory: string, fileName: string) {
  const resolvedFinalDirectory = path.resolve(finalDirectory);
  const finalPath = path.resolve(resolvedFinalDirectory, fileName);
  const relativePath = path.relative(resolvedFinalDirectory, finalPath);

  if (
    relativePath === "" ||
    relativePath.startsWith("..") ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error("Tipo de arquivo invalido");
  }

  return finalPath;
}

async function encodeWithoutMetadata(filePath: string, format: OutputFormat) {
  try {
    const inputBuffer = await fs.readFile(filePath);
    const pipeline = sharp(inputBuffer, {
      failOn: "error",
      limitInputPixels: MAX_UPLOAD_IMAGE_PIXELS,
    }).rotate();

    if (format === "jpeg") {
      return await pipeline.jpeg().toBuffer();
    }

    if (format === "png") {
      return await pipeline.png().toBuffer();
    }

    return await pipeline.webp().toBuffer();
  } catch {
    throw new Error("Imagem invalida");
  }
}

function buildTemporaryOutputPath(finalDirectory: string, finalPath: string) {
  const extension = path.extname(finalPath).toLowerCase();
  const baseName = path.basename(finalPath, extension);

  return path.join(
    path.resolve(finalDirectory),
    `.${baseName}.${randomUUID()}${extension}.tmp`,
  );
}

async function publishCompletedFile(
  temporaryPath: string,
  finalPath: string,
) {
  try {
    await fs.link(temporaryPath, finalPath);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "EEXIST"
    ) {
      throw new Error("Arquivo de upload ja existe");
    }

    throw error;
  }
}

export async function sanitizeUploadedImages(
  files: Express.Multer.File[],
  finalDirectory: string,
) {
  const writtenFinalPaths = new Set<string>();
  const temporaryOutputPaths = new Set<string>();

  try {
    await fs.mkdir(finalDirectory, { recursive: true });

    for (const file of files) {
      const sourcePath = file.path;
      const format = getOutputFormat(file.filename);
      const finalPath = resolveFinalUploadPath(finalDirectory, file.filename);
      const temporaryOutputPath = buildTemporaryOutputPath(
        finalDirectory,
        finalPath,
      );
      const sanitizedBuffer = await encodeWithoutMetadata(sourcePath, format);

      if (sanitizedBuffer.byteLength > maxUploadedImageFileSizeBytes) {
        throw new Error("Arquivo excede o tamanho maximo permitido");
      }

      temporaryOutputPaths.add(temporaryOutputPath);

      await fs.writeFile(temporaryOutputPath, sanitizedBuffer, {
        flag: "wx",
      });
      await publishCompletedFile(temporaryOutputPath, finalPath);
      writtenFinalPaths.add(finalPath);

      await fs.unlink(temporaryOutputPath);
      temporaryOutputPaths.delete(temporaryOutputPath);

      await fs.unlink(sourcePath);

      file.destination = finalDirectory;
      file.path = finalPath;
      file.size = sanitizedBuffer.byteLength;
      file.filename = path.basename(finalPath);
    }
  } catch (error) {
    const currentFilePaths = files
      .map((file) => file.path)
      .filter((filePath): filePath is string => Boolean(filePath));

    await Promise.allSettled(
      [
        ...new Set([
          ...currentFilePaths,
          ...writtenFinalPaths,
          ...temporaryOutputPaths,
        ]),
      ].map((filePath) => fs.unlink(filePath)),
    );

    if (error instanceof Error) {
      throw error;
    }

    throw new Error("Imagem invalida");
  }
}

export interface SanitizedUploadedImage {
  fileName: string;
  data: Buffer;
  contentType: ImageContentType;
}

export async function sanitizeUploadedImagesForStorage(
  files: Express.Multer.File[],
): Promise<SanitizedUploadedImage[]> {
  const sanitizedImages: SanitizedUploadedImage[] = [];

  try {
    for (const file of files) {
      const format = getOutputFormat(file.filename);
      const data = await encodeWithoutMetadata(file.path, format);

      if (data.byteLength > maxUploadedImageFileSizeBytes) {
        throw new Error("Arquivo excede o tamanho maximo permitido");
      }

      sanitizedImages.push({
        fileName: path.basename(file.filename),
        data,
        contentType: getContentType(format),
      });
    }

    const cleanupResults = await Promise.allSettled(
      files.map((file) => fs.unlink(file.path)),
    );

    if (cleanupResults.some((result) => result.status === "rejected")) {
      throw new Error("Falha ao remover arquivos temporarios");
    }

    return sanitizedImages;
  } catch (error) {
    await Promise.allSettled(files.map((file) => fs.unlink(file.path)));

    if (error instanceof Error) {
      throw error;
    }

    throw new Error("Imagem invalida");
  }
}
