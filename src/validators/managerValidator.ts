import { z } from "zod";
import { cpfSchema } from "./cpfValidator";
import { newPasswordSchema } from "./passwordValidator";
import { birthDateSchema } from "./birthDateValidator";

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
    cpf: cpfSchema,
    birthDate: birthDateSchema.optional(),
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
