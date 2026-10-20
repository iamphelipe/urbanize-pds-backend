import { z } from "zod";

import { newPasswordSchema } from "./passwordValidator";

const passwordRecoveryEmailSchema = z
  .string()
  .trim()
  .email("E-mail inválido")
  .max(180)
  .transform((value) => value.toLowerCase());

const passwordRecoveryCodeSchema = z
  .string()
  .trim()
  .regex(
    /^\d{6}$/,
    "Código de recuperação inválido",
  );

const passwordRecoveryResetTokenSchema = z
  .string()
  .trim()
  .regex(
    /^[a-f0-9]{64}$/,
    "Token de recuperação inválido",
  );

export const requestPasswordRecoverySchema = z
  .object({
    email: passwordRecoveryEmailSchema,
  })
  .strict();

export const verifyPasswordRecoveryCodeSchema = z
  .object({
    email: passwordRecoveryEmailSchema,
    code: passwordRecoveryCodeSchema,
  })
  .strict();

export const resetPasswordWithRecoverySchema = z
  .object({
    resetToken: passwordRecoveryResetTokenSchema,
    newPassword: newPasswordSchema,
    confirmPassword: newPasswordSchema,
  })
  .strict()
  .superRefine((data, context) => {
    if (data.newPassword !== data.confirmPassword) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "A confirmação da senha não corresponde à nova senha",
      });
    }
  });
