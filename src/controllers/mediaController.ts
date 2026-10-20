import type { Request, Response } from "express";

import {
  buildCompletionImageUrl,
  buildServiceRequestImageUrl,
} from "../config/mediaStorage";
import { AppError } from "../errors/AppError";
import { findAuthorizedUploadedImage } from "../services/mediaService";

const validFileNamePattern =
  /^[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp)$/i;

function parseFileName(request: Request) {
  const fileName = request.params.fileName;

  if (
    typeof fileName !== "string" ||
    !validFileNamePattern.test(fileName)
  ) {
    throw new AppError(404, "Imagem não encontrada");
  }

  return fileName;
}

async function sendAuthorizedImage(
  request: Request,
  response: Response,
  imageUrl: string,
) {
  const image = await findAuthorizedUploadedImage(
    imageUrl,
    request.user,
  );

  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Content-Disposition", "inline");
  response.setHeader("Content-Type", image.contentType);
  response.setHeader("X-Content-Type-Options", "nosniff");

  return response.send(image.data);
}

export async function serveServiceRequestImage(
  request: Request,
  response: Response,
) {
  const fileName = parseFileName(request);

  return sendAuthorizedImage(
    request,
    response,
    buildServiceRequestImageUrl(fileName),
  );
}

export async function serveServiceRequestCompletionImage(
  request: Request,
  response: Response,
) {
  const fileName = parseFileName(request);

  return sendAuthorizedImage(
    request,
    response,
    buildCompletionImageUrl(fileName),
  );
}
