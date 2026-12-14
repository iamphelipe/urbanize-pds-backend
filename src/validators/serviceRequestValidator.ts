import { z } from "zod";
import { ServiceRequestPriority, ServiceRequestStatus } from "@prisma/client";

export const executorCompletionSyncSchema = z.object({
  clientCompletionId: z.uuid(),
  completionOwnerId: z.uuid(),
  requestUpdatedAt: z.iso.datetime(),
});

export const createServiceRequestSchema = z.object({
  description: z
    .string()
    .trim()
    .min(10, "Descricao deve ter no minimo 10 caracteres")
    .max(1000),

  categoryId: z.union([
    z.string().uuid("Categoria inválida"),
    z.literal("OTHER"),
  ], { error: "Selecione uma categoria válida ou Outros." }),

  clientRequestId: z
    .string()
    .trim()
    .min(8, "Identificador da solicitação inválido")
    .max(128, "Identificador da solicitação inválido")
    .regex(
      /^[A-Za-z0-9._:-]+$/,
      "Identificador da solicitação inválido",
    )
    .optional(),

  latitude: z.coerce
    .number()
    .min(-90, "Latitude invalida")
    .max(90, "Latitude invalida"),

  longitude: z.coerce
    .number()
    .min(-180, "Longitude invalida")
    .max(180, "Longitude invalida"),

  street: z
    .string()
    .trim()
    .min(3, "Rua deve ter no minimo 3 caracteres")
    .max(160),
  district: z
    .string()
    .trim()
    .min(2, "Bairro deve ter no minimo 2 caracteres")
    .max(120),
  complement: z.string().trim().max(160).optional(),
  city: z
    .string()
    .trim()
    .min(2, "Cidade deve ter no minimo 2 caracteres")
    .max(120),
  state: z
    .string()
    .trim()
    .length(2, "Estado deve ter exatamente 2 letras")
    .transform((value) => value.toUpperCase()),
  zipCode: z.string().trim().max(12).optional(),
});

export const updateServiceRequestStatusSchema = z.object({
  status: z.nativeEnum(ServiceRequestStatus),
  note: z.string().trim().max(500, "Observacao muito longa").optional(),
});

export const listServiceRequestsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  status: z.nativeEnum(ServiceRequestStatus).optional(),
  city: z.string().trim().max(120).optional(),
  district: z.string().trim().max(120).optional(),
  search: z.string().trim().max(120).optional(),
});

const categoryFilterSchema = z.union([
  z.string().uuid("Categoria inválida"),
  z.literal("OTHER"),
]);

export const listServiceRequestsQueueQuerySchema = listServiceRequestsQuerySchema.extend({
  status: z.union([z.nativeEnum(ServiceRequestStatus), z.literal("PENDING")]).optional(),
  categoryId: categoryFilterSchema.optional(),
  priority: z.nativeEnum(ServiceRequestPriority).optional(),
});

export const listServiceRequestsMapQuerySchema = z.object({
  status: z.nativeEnum(ServiceRequestStatus).optional(),
  categoryId: categoryFilterSchema.optional(),
  city: z.string().trim().max(120).optional(),
});

export const serviceRequestIdParamSchema = z.object({
  id: z.string().uuid("Solicitacao invalida"),
});

export const serviceRequestImageParamSchema = z.object({
  id: z.string().uuid("Solicitacao invalida"),
  imageId: z.string().uuid("Imagem invalida"),
});

export const assignExecutorsSchema = z.object({
  executorIds: z
    .array(z.string().uuid("Executor inválido"))
    .min(1, "Selecione pelo menos um executor"),
});

export const removeExecutorParamSchema = z.object({
  id: z.string().uuid("ID da solicitação inválido"),
  executorId: z.string().uuid("ID do executor inválido"),
});

export const forwardServiceRequestSchema = z.object({
  departmentId: z.string().uuid("Secretaria inválida"),
  note: z.string().trim().max(500, "Observação muito longa").optional(),
});

export const validateDepartmentCompletionSchema = z.object({
  note: z.string().trim().max(500, "Observação muito longa").optional(),
});

export const rejectDepartmentCompletionSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(10, "O motivo da rejeição deve ter no mínimo 10 caracteres")
    .max(500, "O motivo da rejeição deve ter no máximo 500 caracteres"),
});

export const returnServiceRequestToManagerSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(10, "O motivo da devolução deve ter no mínimo 10 caracteres")
    .max(500, "O motivo da devolução deve ter no máximo 500 caracteres"),
});

export const updateServiceRequestPrioritySchema = z.object({
  priority: z.nativeEnum(ServiceRequestPriority),
});
