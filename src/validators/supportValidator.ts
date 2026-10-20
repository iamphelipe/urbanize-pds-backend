import {
  SupportMessageVisibility,
  SupportTicketCategory,
  SupportTicketOwnerType,
  SupportTicketScope,
  SupportTicketStatus,
} from "@prisma/client";
import { z } from "zod";

const platformCategories = [
  SupportTicketCategory.ACCOUNT_ACCESS,
  SupportTicketCategory.ACCOUNT_DATA,
  SupportTicketCategory.TECHNICAL_ERROR,
  SupportTicketCategory.OTHER,
] as const;

const municipalCategories = [
  SupportTicketCategory.SERVICE_REQUEST_DELAY,
  SupportTicketCategory.SERVICE_REQUEST_EXECUTION,
  SupportTicketCategory.SERVICE_REQUEST_RESULT,
  SupportTicketCategory.MUNICIPAL_GENERAL,
  SupportTicketCategory.OTHER,
] as const;

const requestRelatedCategories = new Set<SupportTicketCategory>([
  SupportTicketCategory.SERVICE_REQUEST_DELAY,
  SupportTicketCategory.SERVICE_REQUEST_EXECUTION,
  SupportTicketCategory.SERVICE_REQUEST_RESULT,
]);

const messageContentSchema = z
  .string()
  .trim()
  .min(5, "A mensagem deve ter pelo menos 5 caracteres")
  .max(4000, "A mensagem deve ter no máximo 4000 caracteres");

const platformTicketSchema = z
  .object({
    scope: z.literal(SupportTicketScope.PLATFORM),
    category: z.enum(platformCategories),
    serviceRequestId: z.undefined().optional(),
    message: messageContentSchema,
  })
  .strict();

const municipalTicketSchema = z
  .object({
    scope: z.literal(SupportTicketScope.MUNICIPAL_SERVICE),
    category: z.enum(municipalCategories),
    serviceRequestId: z.string().uuid("Solicitação inválida").optional(),
    message: messageContentSchema,
  })
  .strict()
  .superRefine((data, context) => {
    if (
      requestRelatedCategories.has(data.category) &&
      !data.serviceRequestId
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["serviceRequestId"],
        message: "Selecione a solicitação relacionada ao atendimento",
      });
    }

    if (
      data.category === SupportTicketCategory.MUNICIPAL_GENERAL &&
      data.serviceRequestId
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["serviceRequestId"],
        message: "Assuntos municipais gerais não devem vincular uma solicitação",
      });
    }
  });

export const createSupportTicketSchema = z.discriminatedUnion("scope", [
  platformTicketSchema,
  municipalTicketSchema,
]);

export const supportTicketIdParamSchema = z.object({
  id: z.string().uuid("Atendimento inválido"),
});

export const listSupportTicketsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  status: z.nativeEnum(SupportTicketStatus).optional(),
  scope: z.nativeEnum(SupportTicketScope).optional(),
  category: z.nativeEnum(SupportTicketCategory).optional(),
  search: z.string().trim().max(80).optional(),
  mine: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

export const listSupportMessagesQuerySchema = z.object({
  cursor: z.string().uuid("Cursor inválido").optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const sendSupportMessageSchema = z
  .object({
    content: messageContentSchema,
    visibility: z.nativeEnum(SupportMessageVisibility).default(
      SupportMessageVisibility.PUBLIC,
    ),
    clientMessageId: z
      .string()
      .uuid("Identificador da mensagem inválido")
      .optional(),
  })
  .strict();

export const updateSupportTicketStatusSchema = z
  .object({
    status: z.nativeEnum(SupportTicketStatus),
  })
  .strict();

export const transferSupportTicketSchema = z
  .object({
    targetOwnerType: z.nativeEnum(SupportTicketOwnerType),
    departmentId: z.string().uuid("Secretaria inválida").optional(),
    reason: z
      .string()
      .trim()
      .min(10, "Informe um motivo com pelo menos 10 caracteres")
      .max(500, "O motivo deve ter no máximo 500 caracteres"),
  })
  .strict()
  .superRefine((data, context) => {
    if (
      data.targetOwnerType === SupportTicketOwnerType.DEPARTMENT &&
      !data.departmentId
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["departmentId"],
        message: "Selecione a Secretaria de destino",
      });
    }

    if (
      data.targetOwnerType !== SupportTicketOwnerType.DEPARTMENT &&
      data.departmentId
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["departmentId"],
        message: "Secretaria só pode ser informada para destino DEPARTMENT",
      });
    }
  });

export const supportSocketJoinSchema = z.object({
  ticketId: z.string().uuid("Atendimento inválido"),
});

export const supportSocketMessageSchema = supportSocketJoinSchema.extend({
  content: messageContentSchema,
  visibility: z.nativeEnum(SupportMessageVisibility).default(
    SupportMessageVisibility.PUBLIC,
  ),
  clientMessageId: z.string().uuid("Identificador da mensagem inválido"),
});
