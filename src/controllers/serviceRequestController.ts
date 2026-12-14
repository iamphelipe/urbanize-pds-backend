import { validateUploadedImages } from "../config/multer";
import fs from "node:fs/promises";
import { AppError } from "../errors/AppError";
import type { NextFunction, Request, Response } from "express";

import {
  createServiceRequestSchema,
  executorCompletionSyncSchema,
  updateServiceRequestStatusSchema,
  listServiceRequestsQuerySchema,
  listServiceRequestsQueueQuerySchema,
  listServiceRequestsMapQuerySchema,
  serviceRequestIdParamSchema,
  serviceRequestImageParamSchema,
  assignExecutorsSchema,
  removeExecutorParamSchema,
  forwardServiceRequestSchema,
  validateDepartmentCompletionSchema,
  returnServiceRequestToManagerSchema,
  rejectDepartmentCompletionSchema,
  updateServiceRequestPrioritySchema,
} from "../validators/serviceRequestValidator";

import {
  createServiceRequestWithMetadata,
  listMyServiceRequests,
  updateServiceRequestStatus,
  findServiceRequestById,
  listServiceRequestsService,
  listServiceRequestHistory,
  listServiceRequestsMap,
  getServiceRequestStats,
  getServiceRequestLocationStats,
  getServiceRequestMonthlyStats,
  listAllServiceRequestImages,
  deleteServiceRequestImage,
  assignExecutorsToServiceRequest,
  removeExecutorFromServiceRequest,
  listExecutorServiceRequests,
  completeExecutorServiceRequestService,
  findExecutorCompletionReceipt,
  forwardServiceRequestToDepartment,
  validateDepartmentCompletion,
  returnServiceRequestToManager,
  rejectDepartmentCompletion,
  updateServiceRequestPriority,
} from "../services/serviceRequestService";
import { ServiceRequestStatus } from "@prisma/client";
import { departmentExecutionCompletionSchema } from "../validators/departmentExecutionValidator";
import {
  assumeSecretaryExecution,
  completeSecretaryExecution,
  listThirdPartyProviders,
  listThirdPartyServiceHistory,
} from "../services/secretaryExecutionService";
import {
  buildCompletionImageUrl,
  buildServiceRequestImageUrl,
} from "../config/mediaStorage";
import {
  removeStoredImages,
  uploadImagesToStorage,
} from "../services/imageStorageService";
import { sanitizeUploadedImagesForStorage } from "../services/uploadedImageSanitizer";
import {
  createUploadRollbackTasks,
  makeRollbackTasksDueNow,
} from "../services/mediaStorageTaskService";
import { runMediaStorageWorkerOnce } from "../workers/mediaStorageWorker";

async function requestDurableUploadRollback(
  taskIds: string[],
  context: string,
) {
  if (taskIds.length === 0) return;

  try {
    await makeRollbackTasksDueNow(taskIds);
    await runMediaStorageWorkerOnce({ taskIds });
  } catch (error) {
    console.error("[MediaStorage] Falha ao acionar rollback duravel", {
      context,
      taskCount: taskIds.length,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

async function create(request: Request, response: Response) {
  const uploadedFiles =
    (request.files as Express.Multer.File[] | undefined) ?? [];

  let serviceRequest;
  let created = true;
  let uploadedObjectKeys: string[] = [];
  let rollbackTaskIds: string[] = [];
  let databaseCommitted = false;

  try {
    const data = createServiceRequestSchema.parse({
      ...request.body,
    });

    await validateUploadedImages(uploadedFiles);
    const sanitizedImages =
      await sanitizeUploadedImagesForStorage(uploadedFiles);

    const storageImages = sanitizedImages.map((image) => ({
      objectKey: image.fileName,
      data: image.data,
      contentType: image.contentType,
    }));

    rollbackTaskIds = await createUploadRollbackTasks(
      storageImages.map(({ objectKey }) => objectKey),
    );
    uploadedObjectKeys = await uploadImagesToStorage(storageImages);

    const imageUrls = sanitizedImages.map((image) =>
      buildServiceRequestImageUrl(image.fileName),
    );

    const result =
      await createServiceRequestWithMetadata({
        ...data,
        imageUrls,
        citizenId: request.user.id,
        mediaStorageRollbackTaskIds: rollbackTaskIds,
      });

    serviceRequest = result.serviceRequest;
    created = result.created;
    databaseCommitted = result.created;

    if (!created) {
      await removeStoredImages(
        uploadedObjectKeys,
        "idempotent-request-upload",
      );
      await requestDurableUploadRollback(
        rollbackTaskIds,
        "idempotent-request-upload",
      );
      uploadedObjectKeys = [];
      rollbackTaskIds = [];
    }
  } catch (error) {
    if (!databaseCommitted) {
      await removeStoredImages(
        uploadedObjectKeys,
        "request-creation-failure",
      );
      await requestDurableUploadRollback(
        rollbackTaskIds,
        "request-creation-failure",
      );
    }
    await removeUploadedFiles(uploadedFiles);
    throw error;
  }

  return response
    .status(created ? 201 : 200)
    .json(serviceRequest);
}

async function list(request: Request, response: Response) {
  const query = listServiceRequestsQueueQuerySchema.parse(request.query);

  const result = await listServiceRequestsService({
    page: query.page,
    limit: query.limit,
    status: query.status,
    categoryId: query.categoryId,
    priority: query.priority,
    city: query.city ? String(query.city) : undefined,
    district: query.district ? String(query.district) : undefined,
    search: query.search ? String(query.search) : undefined,
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(result);
}

async function listMy(request: Request, response: Response) {
  const query = listServiceRequestsQuerySchema.parse(request.query);

  const result = await listMyServiceRequests(request.user.id, {
    page: query.page,
    limit: query.limit,
    status: query.status,
    city: query.city,
    district: query.district,
    search: query.search,
  });

  return response.json(result);
}

async function updateStatus(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { status, note } = updateServiceRequestStatusSchema.parse(request.body);

  const serviceRequest = await updateServiceRequestStatus(
    id,
    status,
    {
      id: String(request.user?.id),
      role: String(request.user?.role),
      municipalityId: request.user?.municipalityId,
    },
    note,
  );

  return response.json(serviceRequest);
}

async function updatePriority(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { priority } = updateServiceRequestPrioritySchema.parse(request.body);

  const serviceRequest = await updateServiceRequestPriority({
    serviceRequestId: id,
    priority,
    authUser: {
      id: request.user.id,
      role: request.user.role,
      municipalityId: request.user.municipalityId,
      departmentId: request.user.departmentId,
    },
  });

  return response.json(serviceRequest);
}

async function forwardToDepartment(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { departmentId, note } = forwardServiceRequestSchema.parse(
    request.body,
  );

  if (!request.user.municipalityId) {
    throw new Error("Gestor não está vinculado a nenhum município");
  }

  const serviceRequest = await forwardServiceRequestToDepartment({
    serviceRequestId: id,
    departmentId,
    managerId: request.user.id,
    managerMunicipalityId: request.user.municipalityId,
    note,
  });

  return response.json(serviceRequest);
}

async function validateCompletion(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { note } = validateDepartmentCompletionSchema.parse(request.body);

  if (!request.user.municipalityId || !request.user.departmentId) {
    throw new Error(
      "Responsável não está vinculado a um município e uma secretaria",
    );
  }

  const serviceRequest = await validateDepartmentCompletion({
    serviceRequestId: id,
    departmentManagerId: request.user.id,
    municipalityId: request.user.municipalityId,
    departmentId: request.user.departmentId,
    note,
  });

  return response.json(serviceRequest);
}

async function rejectCompletion(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { reason } = rejectDepartmentCompletionSchema.parse(request.body);

  if (!request.user.municipalityId || !request.user.departmentId) {
    throw new Error(
      "Responsável não está vinculado a um município e uma secretaria",
    );
  }

  const serviceRequest = await rejectDepartmentCompletion({
    serviceRequestId: id,
    departmentManagerId: request.user.id,
    municipalityId: request.user.municipalityId,
    departmentId: request.user.departmentId,
    reason,
  });

  return response.json(serviceRequest);
}

async function findById(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);

  const serviceRequest = await findServiceRequestById(id, {
    id: String(request.user?.id),
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(serviceRequest);
}

async function listHistory(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);

  const histories = await listServiceRequestHistory(id, {
    id: String(request.user?.id),
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(histories);
}

async function listMap(request: Request, response: Response) {
  const query = listServiceRequestsMapQuerySchema.parse(request.query);

  const serviceRequests = await listServiceRequestsMap(
    {
      status: query.status as ServiceRequestStatus,
      categoryId: query.categoryId,
      city: query.city ? String(query.city) : undefined,
    },
    {
      role: String(request.user?.role),
      municipalityId: request.user?.municipalityId,
      departmentId: request.user?.departmentId,
    },
  );

  return response.json(serviceRequests);
}

async function stats(request: Request, response: Response) {
  const result = await getServiceRequestStats({
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(result);
}

async function locationStats(request: Request, response: Response) {
  const result = await getServiceRequestLocationStats({
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(result);
}

async function monthlyStats(request: Request, response: Response) {
  const result = await getServiceRequestMonthlyStats({
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(result);
}

async function listImages(request: Request, response: Response) {
  const images = await listAllServiceRequestImages({
    role: String(request.user?.role),
    municipalityId: request.user?.municipalityId,
    departmentId: request.user?.departmentId,
  });

  return response.json(images);
}

async function deleteServiceRequestImageController(
  req: Request,
  res: Response,
) {
  const { id, imageId } = serviceRequestImageParamSchema.parse(req.params);

  const result = await deleteServiceRequestImage(
    imageId,
    {
      role: String(req.user?.role),
      municipalityId: req.user?.municipalityId,
      departmentId: req.user?.departmentId,
    },
    id,
  );

  return res.json(result);
}

async function assignExecutors(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { executorIds } = assignExecutorsSchema.parse(request.body);

  const serviceRequest = await assignExecutorsToServiceRequest(
    id,
    executorIds,
    {
      id: request.user!.id,
      role: request.user!.role,
      municipalityId: request.user!.municipalityId ?? undefined,
      departmentId: request.user!.departmentId ?? undefined,
    },
  );

  return response.json(serviceRequest);
}

async function removeExecutor(request: Request, response: Response) {
  const { id, executorId } = removeExecutorParamSchema.parse(request.params);

  const result = await removeExecutorFromServiceRequest(id, executorId, {
    id: request.user!.id,
    role: request.user!.role,
    municipalityId: request.user!.municipalityId ?? undefined,
    departmentId: request.user!.departmentId ?? undefined,
  });

  return response.json(result);
}

async function listMyAssigned(request: Request, response: Response) {
  const query = listServiceRequestsQuerySchema.parse(request.query);

  const result = await listExecutorServiceRequests(request.user!.id, {
    page: query.page,
    limit: query.limit,
    status: query.status,
    city: query.city,
    district: query.district,
    search: query.search,
  });

  return response.json(result);
}

async function removeUploadedFiles(files: Express.Multer.File[]) {
  await Promise.allSettled(files.map((file) => fs.unlink(file.path)));
}

async function completeServiceRequestController(
  req: Request,
  res: Response,
  next: NextFunction,
  mode: "EXECUTOR" | "SECRETARY",
) {
  const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
  let uploadedObjectKeys: string[] = [];
  let rollbackTaskIds: string[] = [];
  let databaseCommitted = false;
  let sync: { id: string; executorId: string; clientCompletionId: string; requestUpdatedAt: string } | undefined;

  try {
    const executorId = req.user.id;
    const { id } = serviceRequestIdParamSchema.parse(req.params);
    const departmentData = mode === "SECRETARY"
      ? departmentExecutionCompletionSchema.parse(req.body)
      : null;

    if (mode === "EXECUTOR" && (
      req.body?.clientCompletionId !== undefined ||
      req.body?.completionOwnerId !== undefined ||
      req.body?.requestUpdatedAt !== undefined
    )) {
      const { clientCompletionId, completionOwnerId, requestUpdatedAt } =
        executorCompletionSyncSchema.parse(req.body);
      if (completionOwnerId !== executorId) {
        throw new AppError(403, "Este envio foi salvo em outra conta de executor.");
      }
      sync = { id, executorId, clientCompletionId, requestUpdatedAt };
      const receipt = await findExecutorCompletionReceipt(id, executorId, clientCompletionId);
      if (receipt) {
        await removeUploadedFiles(uploadedFiles);
        return res.json(receipt);
      }
    }

    const note = typeof req.body?.note === "string" ? req.body.note : undefined;

    if (uploadedFiles.length > 5) {
      await removeUploadedFiles(uploadedFiles);

      return res.status(400).json({
        message: "É permitido enviar no máximo 5 fotos da conclusão",
      });
    }

    await validateUploadedImages(uploadedFiles);
    const sanitizedImages =
      await sanitizeUploadedImagesForStorage(uploadedFiles);
    const storageImages = sanitizedImages.map((image) => {
      const objectKey = `service-request-completions/${image.fileName}`;

      return {
        objectKey,
        data: image.data,
        contentType: image.contentType,
      };
    });

    rollbackTaskIds = await createUploadRollbackTasks(
      storageImages.map(({ objectKey }) => objectKey),
    );
    uploadedObjectKeys = await uploadImagesToStorage(storageImages);

    const imageUrls = sanitizedImages.map((image) =>
      buildCompletionImageUrl(image.fileName),
    );

    const result = departmentData ? await completeSecretaryExecution(
      id, req.user, departmentData, imageUrls, rollbackTaskIds,
    ) : await completeExecutorServiceRequestService({
      serviceRequestId: id,
      executorId,
      clientCompletionId: sync?.clientCompletionId,
      requestUpdatedAt: sync?.requestUpdatedAt,
      imageUrls,
      note,
      mediaStorageRollbackTaskIds: rollbackTaskIds,
    });

    databaseCommitted = true;

    return res.json(result);
  } catch (error) {
    if (!databaseCommitted) {
      await removeStoredImages(
        uploadedObjectKeys,
        "completion-creation-failure",
      );
      await requestDurableUploadRollback(
        rollbackTaskIds,
        "completion-creation-failure",
      );
    }
    await removeUploadedFiles(uploadedFiles);

    // Outra tentativa pode ter confirmado o mesmo envio enquanto esta aguardava.
    if (sync && !databaseCommitted) {
      const receipt = await findExecutorCompletionReceipt(sync.id, sync.executorId, sync.clientCompletionId)
        .catch(() => null);
      if (receipt) return res.json(receipt);
    }

    return next(error);
  }
}

export function completeExecutorServiceRequestController(req: Request, res: Response, next: NextFunction) {
  return completeServiceRequestController(req, res, next, "EXECUTOR");
}

export function completeSecretaryServiceRequestController(req: Request, res: Response, next: NextFunction) {
  return completeServiceRequestController(req, res, next, "SECRETARY");
}

export async function assumeSecretaryExecutionController(req: Request, res: Response) {
  const { id } = serviceRequestIdParamSchema.parse(req.params);
  return res.json(await assumeSecretaryExecution(id, req.user));
}

export async function listThirdPartyProvidersController(req: Request, res: Response) {
  return res.json(await listThirdPartyProviders(req.user, req.query));
}

export async function listThirdPartyHistoryController(req: Request, res: Response) {
  const { id } = serviceRequestIdParamSchema.parse(req.params);
  return res.json(await listThirdPartyServiceHistory(id, req.user));
}

async function returnToManager(request: Request, response: Response) {
  const { id } = serviceRequestIdParamSchema.parse(request.params);
  const { reason } = returnServiceRequestToManagerSchema.parse(request.body);

  if (!request.user.municipalityId || !request.user.departmentId) {
    throw new Error(
      "Responsável não está vinculado a um município e uma secretaria",
    );
  }

  const serviceRequest = await returnServiceRequestToManager({
    serviceRequestId: id,
    departmentManagerId: request.user.id,
    departmentManagerMunicipalityId: request.user.municipalityId,
    departmentManagerDepartmentId: request.user.departmentId,
    reason,
  });

  return response.json(serviceRequest);
}

export {
  create,
  list,
  listMy,
  updateStatus,
  updatePriority,
  forwardToDepartment,
  validateCompletion,
  findById,
  listHistory,
  listMap,
  stats,
  locationStats,
  monthlyStats,
  listImages,
  deleteServiceRequestImageController,
  assignExecutors,
  removeExecutor,
  listMyAssigned,
  returnToManager,
  rejectCompletion,
};
