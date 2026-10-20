import { Buffer } from "node:buffer";
import { z } from "zod";

import { isPasswordInBlocklist } from "../security/passwordBlocklist";

export const PASSWORD_MIN_LENGTH = 15;
export const BCRYPT_PASSWORD_MAX_BYTES = 72;

export function getPasswordLength(password: string) {
  return Array.from(password).length;
}

export function isPasswordWithinBcryptLimit(password: string) {
  return (
    Buffer.byteLength(password, "utf8") <=
    BCRYPT_PASSWORD_MAX_BYTES
  );
}

export function createPasswordInputSchema(
  requiredMessage = "Senha é obrigatória",
) {
  return z
    .string()
    .min(1, requiredMessage)
    .refine(isPasswordWithinBcryptLimit, {
      message: `Senha deve ter no máximo ${BCRYPT_PASSWORD_MAX_BYTES} bytes em UTF-8`,
    });
}

export const passwordInputSchema =
  createPasswordInputSchema();

export const newPasswordSchema = z
  .string()
  .refine(
    (password) =>
      getPasswordLength(password) >= PASSWORD_MIN_LENGTH,
    {
      message: `Senha deve ter no mínimo ${PASSWORD_MIN_LENGTH} caracteres`,
    },
  )
  .refine(isPasswordWithinBcryptLimit, {
    message: `Senha deve ter no máximo ${BCRYPT_PASSWORD_MAX_BYTES} bytes em UTF-8`,
  })
  .refine((password) => !isPasswordInBlocklist(password), {
    message:
      "Senha muito comum, esperada ou comprometida. Escolha uma senha diferente.",
  });
