import { UserRole } from "@prisma/client";
import { z } from "zod";
import { newPasswordSchema } from "./passwordValidator";
import { birthDateSchema } from "./birthDateValidator";

const booleanQuerySchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

export const resetUserPasswordSchema = z.object({
  newPassword: newPasswordSchema,
});

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email().max(180).toLowerCase().optional(),
    confirmEmailChange: z.literal(true).optional(),
    phone: z.string().trim().max(20).optional(),
    birthDate: birthDateSchema.optional(),
    municipalityId: z.string().uuid().optional(),
  })
  .strict()
  .refine(({ confirmEmailChange: _confirmation, ...fields }) => Object.values(fields).some((value) => value !== undefined), {
    message: "Informe ao menos um campo permitido para atualização",
  });

export const userIdParamSchema = z.object({
  userId: z.string().uuid("Usuario invalido"),
});

export const updateUserRoleSchema = z.object({
  role: z.nativeEnum(UserRole),
});

export const updateUserStatusSchema = z.object({
  isActive: z.boolean(),
});

export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().max(120).optional(),
  role: z.nativeEnum(UserRole).optional(),
  municipalityId: z.string().uuid().optional(),
  municipalityFolder: z.union([z.uuid(), z.literal("unassigned")]).optional(),
  isActive: booleanQuerySchema.optional(),
});
