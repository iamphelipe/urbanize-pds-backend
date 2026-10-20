import "dotenv/config";
import path from "node:path";
import { z } from "zod";

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),

    PORT: z.coerce.number().int().min(1).max(65535).default(3333),

    DATABASE_URL: z.string().min(1, "DATABASE_URL é obrigatória"),

    JWT_SECRET: z
      .string()
      .min(32, "JWT_SECRET precisa ter pelo menos 32 caracteres"),

    EMAIL_VERIFICATION_SECRET: z
      .string()
      .min(
        32,
        "EMAIL_VERIFICATION_SECRET precisa ter pelo menos 32 caracteres",
      ),

    PASSWORD_RECOVERY_SECRET: z
      .string()
      .min(
        32,
        "PASSWORD_RECOVERY_SECRET precisa ter pelo menos 32 caracteres",
      ),

    SOCIAL_AUTH_SECRET: z
      .string()
      .min(32, "SOCIAL_AUTH_SECRET precisa ter pelo menos 32 caracteres"),

    GOOGLE_AUTH_CLIENT_ID: z
      .string()
      .trim()
      .refine(
        (value) =>
          value === "" || value.endsWith(".apps.googleusercontent.com"),
        "GOOGLE_AUTH_CLIENT_ID precisa ser um Client ID válido",
      )
      .default(""),

    APPLE_AUTH_CLIENT_ID: z.string().trim().default(""),
    APPLE_TEAM_ID: z.string().trim().default(""),
    APPLE_KEY_ID: z.string().trim().default(""),
    APPLE_PRIVATE_KEY: z.string().default(""),
    APPLE_TOKEN_ENCRYPTION_KEY: z.string().trim().refine(
      (value) => value === "" || /^[a-fA-F0-9]{64}$/.test(value),
      "APPLE_TOKEN_ENCRYPTION_KEY deve ter 64 caracteres hexadecimais",
    ).default(""),

    MAIL_TRANSPORT: z.enum(["resend", "noop"]).default("noop"),

    RESEND_API_KEY: z.string().trim().default(""),

    MAIL_FROM: z.string().trim().default(""),

    DEMAND_EMAIL_NOTIFICATIONS_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),

    WEB_URL: z.string().url("WEB_URL precisa ser uma URL válida"),

    JWT_EXPIRES_IN: z
      .string()
      .regex(
        /^\d+[smhd]$/i,
        "JWT_EXPIRES_IN deve usar formatos como 15m, 1h ou 1d",
      )
      .default("15m"),

    JWT_ISSUER: z.string().trim().min(1).default("urbanize-api"),

    JWT_AUDIENCE: z.string().trim().min(1).default("urbanize-web"),

    REFRESH_TOKEN_EXPIRES_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(30)
      .default(7),

    JSON_BODY_LIMIT: z
      .string()
      .regex(
        /^\d+(b|kb|mb)$/i,
        "JSON_BODY_LIMIT deve usar formatos como 100kb ou 1mb",
      )
      .default("1mb"),

    UPLOADS_DIR: z.string().trim().min(1).default("uploads"),

    TEMP_UPLOADS_DIR: z
      .string()
      .trim()
      .min(1)
      .default("uploads/.tmp"),

    IMAGE_STORAGE_PROVIDER: z
      .enum(["local", "supabase"])
      .default("local"),

    SUPABASE_URL: z.string().trim().default(""),

    SUPABASE_SECRET_KEY: z.string().trim().default(""),

    SUPABASE_STORAGE_BUCKET: z
      .string()
      .trim()
      .regex(
        /^[a-z0-9][a-z0-9._-]{0,62}$/,
        "SUPABASE_STORAGE_BUCKET possui formato invalido",
      )
      .default("urbanize-private-media"),

    MEDIA_STORAGE_WORKER_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    MEDIA_STORAGE_UPLOAD_GRACE_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(86400)
      .default(1800),

    SWAGGER_ENABLED: z
      .enum(["true", "false"])
      .optional()
      .transform((value) =>
        value === undefined ? undefined : value === "true",
      ),

    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

    PUSH_NOTIFICATIONS_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    EXPO_ACCESS_TOKEN: z.string().trim().default(""),

    SENTRY_DSN: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || value.startsWith("https://"),
      "SENTRY_DSN precisa ser uma URL HTTPS válida",
    )
    .default(""),
    })
  .superRefine((values, context) => {
    if (values.MAIL_TRANSPORT === "resend") {
      if (!values.RESEND_API_KEY) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["RESEND_API_KEY"],
          message: "RESEND_API_KEY é obrigatória quando MAIL_TRANSPORT=resend",
        });
      }

      if (!values.MAIL_FROM) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["MAIL_FROM"],
          message: "MAIL_FROM é obrigatória quando MAIL_TRANSPORT=resend",
        });
      }
    }

    if (
      values.NODE_ENV === "production" &&
      values.MAIL_TRANSPORT !== "resend"
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MAIL_TRANSPORT"],
        message: "MAIL_TRANSPORT deve ser resend em produção",
      });
    }

    if (values.NODE_ENV === "production" && values.TRUST_PROXY_HOPS === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUST_PROXY_HOPS"],
        message:
          "TRUST_PROXY_HOPS deve ser pelo menos 1 em produção atrás do Render",
      });
    }

    if (values.NODE_ENV === "production" && !values.GOOGLE_AUTH_CLIENT_ID) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GOOGLE_AUTH_CLIENT_ID"],
        message: "GOOGLE_AUTH_CLIENT_ID é obrigatório em produção",
      });
    }

    if (
      values.NODE_ENV === "production" &&
      values.IMAGE_STORAGE_PROVIDER === "local" &&
      !path.isAbsolute(values.UPLOADS_DIR)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["UPLOADS_DIR"],
        message:
          "UPLOADS_DIR deve apontar para um caminho absoluto de disco persistente em produção",
      });
    }

    if (
      values.NODE_ENV === "production" &&
      !path.isAbsolute(values.TEMP_UPLOADS_DIR)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TEMP_UPLOADS_DIR"],
        message:
          "TEMP_UPLOADS_DIR deve apontar para um caminho absoluto em produção",
      });
    }

    if (values.IMAGE_STORAGE_PROVIDER === "supabase") {
      let validSupabaseUrl = false;

      try {
        const parsedUrl = new URL(values.SUPABASE_URL);
        validSupabaseUrl =
          parsedUrl.protocol === "https:" &&
          !parsedUrl.username &&
          !parsedUrl.password &&
          !parsedUrl.search &&
          !parsedUrl.hash &&
          (parsedUrl.pathname === "/" || parsedUrl.pathname === "");
      } catch {
        validSupabaseUrl = false;
      }

      if (!validSupabaseUrl) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SUPABASE_URL"],
          message:
            "SUPABASE_URL deve ser uma origem HTTPS valida quando IMAGE_STORAGE_PROVIDER=supabase",
        });
      }

      if (!values.SUPABASE_SECRET_KEY) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SUPABASE_SECRET_KEY"],
          message:
            "SUPABASE_SECRET_KEY e obrigatoria quando IMAGE_STORAGE_PROVIDER=supabase",
        });
      }
    }
  });

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.error("Erro nas variáveis de ambiente:");

  parsedEnv.error.issues.forEach((issue) => {
    console.error(`- ${issue.path.join(".")}: ${issue.message}`);
  });

  process.exit(1);
}

export const env = parsedEnv.data;
