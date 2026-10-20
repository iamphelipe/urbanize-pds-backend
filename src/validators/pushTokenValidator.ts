import { z } from "zod";

const expoPushTokenSchema = z
  .string()
  .trim()
  .min(1, "Expo Push Token obrigatório")
  .max(255, "Expo Push Token inválido")
  .regex(
    /^(?:ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]+\]$/,
    "Expo Push Token inválido",
  );

export const registerPushTokenSchema = z
  .object({
    expoPushToken: expoPushTokenSchema,
    platform: z.enum(["IOS", "ANDROID"], {
      error: "Plataforma inválida",
    }),
  })
  .strict();

export const unregisterPushTokenSchema = z
  .object({
    expoPushToken: expoPushTokenSchema,
  })
  .strict();

export type RegisterPushTokenInput = z.infer<
  typeof registerPushTokenSchema
>;
