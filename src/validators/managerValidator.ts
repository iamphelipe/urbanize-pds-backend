import { z } from "zod";
import { newPasswordSchema } from "./passwordValidator";

const creationEmailSchema = z
  .string()
  .trim()
  .email("E-mail invalido")
  .max(180)
  .transform((value) => value.toLowerCase());

export const createManagerSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Nome e obrigatorio")
      .max(120),
    email: creationEmailSchema,
    password: newPasswordSchema,
    phone: z.string().trim().max(20).optional(),
    cpf: z
      .string()
      .trim()
      .regex(/^\d{11}$/, "CPF invalido"),
    birthDate: z.string().date().optional(),
    municipalityId: z.string().uuid("Prefeitura invalida"),
  })
  .strict();

export const createExecutorSchema =
  createManagerSchema.omit({
    municipalityId: true,
  });

export const createDepartmentManagerSchema =
  createManagerSchema.omit({
    municipalityId: true,
  });
