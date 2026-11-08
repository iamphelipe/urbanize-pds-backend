import { z } from "zod";
import {
  createPasswordInputSchema,
  newPasswordSchema,
} from "./passwordValidator";

const emailSchema = z
  .string()
  .trim()
  .email("E-mail inválido")
  .max(180, "E-mail deve ter no máximo 180 caracteres");

export const updateMyProfileSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "Nome deve ter no mínimo 3 caracteres")
      .max(120, "Nome deve ter no máximo 120 caracteres")
      .optional(),
    phone: z
      .union([
        z
          .string()
          .trim()
          .max(
            20,
            "Telefone deve ter no máximo 20 caracteres",
          ),
        z.null(),
      ])
      .optional(),
    birthDate: z
      .union([
        z
          .string()
          .date("Data de nascimento inválida"),
        z.null(),
      ])
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      Object.values(data).some(
        (value) => value !== undefined,
      ),
    "Informe ao menos um dado para atualização",
  );

export const requestMyEmailChangeSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export const confirmMyEmailChangeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Código de confirmação inválido"),
  })
  .strict();

export const requestStaffEmailChangeSchema = requestMyEmailChangeSchema.extend({
  currentPassword: createPasswordInputSchema("Senha atual é obrigatória"),
});

export const confirmStaffEmailChangeSchema = confirmMyEmailChangeSchema.extend({
  currentEmailCode: z.string().trim().regex(/^\d{6}$/, "Código do e-mail atual inválido"),
});

export const changeMyPasswordSchema = z
  .object({
    currentPassword: createPasswordInputSchema(
      "Senha atual é obrigatória",
    ),
    newPassword: newPasswordSchema,
    confirmNewPassword: createPasswordInputSchema(
      "Confirme a nova senha",
    ),
  })
  .strict()
  .refine(
    (data) =>
      data.newPassword === data.confirmNewPassword,
    {
      message:
        "A confirmação da nova senha não corresponde",
      path: ["confirmNewPassword"],
    },
  );
