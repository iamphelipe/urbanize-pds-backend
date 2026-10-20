import multer from 'multer';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';

import {
  ensureMediaStorageDirectories,
  temporaryServiceRequestUploadsDirectory,
} from './mediaStorage';
import {
  maxUploadedImageFileSizeBytes,
  maxUploadedImageFiles,
} from './uploadLimits';

const uploadDir = temporaryServiceRequestUploadsDirectory;
const allowedMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const allowedExtensions = new Set(['.jpg', '.jpeg', '.png', '.webp']);

ensureMediaStorageDirectories();

const storage = multer.diskStorage({
  destination: uploadDir,

  filename(request, file, callback) {
    const fileHash = crypto.randomBytes(16).toString('hex');
    const extension = path.extname(file.originalname).toLowerCase();

    const fileName = `${fileHash}${extension}`;

    return callback(null, fileName);
  },
});

export const upload = multer({
  storage,
  limits: {
    fileSize: maxUploadedImageFileSizeBytes,
    files: maxUploadedImageFiles,
  },
  fileFilter(request, file, callback) {
    const extension = path.extname(file.originalname).toLowerCase();

    if (
      allowedMimeTypes.has(file.mimetype) &&
      allowedExtensions.has(extension)
    ) {
      return callback(null, true);
    }

    return callback(new Error('Tipo de arquivo invalido'));
  },
});

function hasValidImageSignature(buffer: Buffer) {
  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;

  const isPng =
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

  const isWebp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  return isJpeg || isPng || isWebp;
}

export async function validateUploadedImages(files: Express.Multer.File[]) {
  for (const file of files) {
    const buffer = await fs.promises.readFile(file.path);

    if (!hasValidImageSignature(buffer)) {
      await Promise.all(
        files.map((uploadedFile) =>
          fs.promises.unlink(uploadedFile.path).catch(() => undefined),
        ),
      );

      throw new Error('Tipo de arquivo invalido');
    }
  }
}
