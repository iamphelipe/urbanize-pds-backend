import crypto from "node:crypto";
import path from "node:path";

import multer from "multer";

import {
  ensureMediaStorageDirectories,
  temporaryCompletionUploadsDirectory,
} from "../config/mediaStorage";
import {
  maxUploadedImageFileSizeBytes,
  maxUploadedImageFiles,
} from "../config/uploadLimits";

const uploadDir = temporaryCompletionUploadsDirectory;

ensureMediaStorageDirectories();

const allowedMimeTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

const allowedExtensions = new Set([".jpg", ".jpeg", ".png", ".webp"]);

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, uploadDir);
  },

  filename: (_req, file, callback) => {
    const fileExtension = path.extname(file.originalname).toLowerCase();
    const randomName = crypto.randomUUID();

    callback(null, `${randomName}${fileExtension}`);
  },
});

export const completionPhotoUpload = multer({
  storage,

  limits: {
    fileSize: maxUploadedImageFileSizeBytes,
    files: maxUploadedImageFiles,
  },

  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();

    if (
      allowedMimeTypes.has(file.mimetype) &&
      allowedExtensions.has(extension)
    ) {
      return callback(null, true);
    }

    return callback(
      new Error(
        "Tipo de arquivo inválido: as fotos devem ser JPG, PNG ou WEBP",
      ),
    );
  },
}).array("photos", 5);
