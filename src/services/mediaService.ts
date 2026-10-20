import { imageStorage } from "../config/imageStorage";
import { AppError } from "../errors/AppError";
import { completionUploadsUrlPrefix } from "../config/mediaStorage";
import { prisma } from "../lib/prisma";
import { ImageStorageError } from "../storage/imageStorage";
import { imageUrlPathToObjectKey } from "../storage/objectKey";
import { findServiceRequestById } from "./serviceRequestService";

interface MediaAccessUser {
  id: string;
  role: string;
  municipalityId?: string;
  departmentId?: string;
}

async function findServiceRequestIdByImageUrl(imageUrl: string) {
  if (
    imageUrl.startsWith(completionUploadsUrlPrefix)
  ) {
    const image =
      await prisma.serviceRequestCompletionImage.findFirst({
        where: {
          imageUrl,
        },
        select: {
          completion: {
            select: {
              serviceRequestId: true,
            },
          },
        },
      });

    return image?.completion.serviceRequestId ?? null;
  }

  const image = await prisma.serviceRequestImage.findFirst({
    where: {
      imageUrl,
    },
    select: {
      serviceRequestId: true,
    },
  });

  return image?.serviceRequestId ?? null;
}

export async function findAuthorizedUploadedImage(
  imageUrl: string,
  authUser: MediaAccessUser,
) {
  const serviceRequestId =
    await findServiceRequestIdByImageUrl(imageUrl);

  if (!serviceRequestId) {
    throw new AppError(404, "Imagem não encontrada");
  }

  await findServiceRequestById(serviceRequestId, authUser);

  let objectKey: string;

  try {
    objectKey = imageUrlPathToObjectKey(imageUrl);
  } catch {
    throw new AppError(404, "Imagem não encontrada");
  }

  try {
    return await imageStorage.download(objectKey);
  } catch (error) {
    if (
      error instanceof ImageStorageError &&
      (error.code === "NOT_FOUND" || error.code === "INVALID_INPUT")
    ) {
      throw new AppError(404, "Imagem não encontrada");
    }

    throw new AppError(503, "Imagem temporariamente indisponível");
  }
}
