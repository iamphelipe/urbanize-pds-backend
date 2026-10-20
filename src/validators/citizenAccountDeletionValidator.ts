import { z } from "zod";

export const confirmCitizenAccountDeletionSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(
        /^\d{6}$/,
        "Código de confirmação inválido",
      ),
  })
  .strict();

export const reactivateCitizenAccountSchema = z
  .object({
    token: z
      .string()
      .trim()
      .regex(
        /^[a-f0-9]{64}$/,
        "Token de reativação inválido",
      ),
  })
  .strict();
