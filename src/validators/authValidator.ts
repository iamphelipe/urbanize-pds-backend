import { z } from "zod";
import { cpfSchema } from "./cpfValidator";
import { birthDateSchema } from "./birthDateValidator";
import { newPasswordSchema, passwordInputSchema } from "./passwordValidator";
import {
  CITIZEN_MINIMUM_AGE_MESSAGE,
  isAtLeastCitizenMinimumAge,
  parseDateOnlyToUtc,
} from "../utils/citizenAge";

const emailSchema = z
  .string()
  .trim()
  .email("E-mail invalido")
  .max(180)
  .transform((value) => value.toLowerCase());

const optionalCitizenCpfSchema = z.preprocess(
  (value) =>
    value === null || (typeof value === "string" && value.trim() === "")
      ? undefined
      : value,
  cpfSchema.optional(),
);

export const registerSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "Nome deve ter no minimo 3 caracteres")
      .max(120),
    email: emailSchema,
    password: newPasswordSchema,
    phone: z.string().trim().max(20).optional(),
    cpf: optionalCitizenCpfSchema,
    birthDate: birthDateSchema
      .refine(
        (value) => isAtLeastCitizenMinimumAge(parseDateOnlyToUtc(value)),
        { message: CITIZEN_MINIMUM_AGE_MESSAGE },
      ),
  })
  .strict();

export const verifyCitizenEmailSchema = z
  .object({
    email: emailSchema,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Código de verificação inválido"),
  })
  .strict();

export const resendCitizenEmailVerificationSchema = z
  .object({
    email: emailSchema,
  })
  .strict();

export const loginSchema = z
  .object({
    email: emailSchema,
    password: passwordInputSchema,
  })
  .strict();

export const mobileSessionSchema = z
  .object({
    refreshToken: z
      .string()
      .regex(/^[A-Fa-f0-9]{128}$/, "Refresh token inválido"),
  })
  .strict();

const socialAuthContinuationTokenSchema = z
  .string()
  .trim()
  .regex(
    /^[a-f0-9]{64}$/,
    "Token de continuação inválido",
  );

export const googleAuthenticationSchema = z
  .object({
    idToken: z
      .string()
      .trim()
      .min(100, "ID token Google inválido")
      .max(8192, "ID token Google inválido")
      .regex(
        /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
        "ID token Google inválido",
      ),
  })
  .strict();

export const completeGoogleRegistrationSchema = z
  .object({
    continuationToken:
      socialAuthContinuationTokenSchema,
    name: z
      .string()
      .trim()
      .min(3, "Nome deve ter no minimo 3 caracteres")
      .max(120),
    phone: z.string().trim().max(20).optional(),
    cpf: optionalCitizenCpfSchema,
    birthDate: birthDateSchema
      .refine(
        (value) =>
          isAtLeastCitizenMinimumAge(
            parseDateOnlyToUtc(value),
          ),
        {
          message: CITIZEN_MINIMUM_AGE_MESSAGE,
        },
      ),
  })
  .strict();

export const verifyGoogleAccountLinkSchema = z
  .object({
    continuationToken:
      socialAuthContinuationTokenSchema,
    code: z
      .string()
      .trim()
      .regex(
        /^\d{6}$/,
        "Código de vinculação inválido",
      ),
  })
  .strict();

export const resendGoogleAccountLinkCodeSchema = z
  .object({
    continuationToken:
      socialAuthContinuationTokenSchema,
  })
  .strict();

export const appleAuthenticationSchema = z.object({
  idToken: googleAuthenticationSchema.shape.idToken,
  authorizationCode: z.string().trim().min(1).max(8192),
  challengeToken: socialAuthContinuationTokenSchema,
  name: z.string().trim().min(1).max(120).optional(),
}).strict();
