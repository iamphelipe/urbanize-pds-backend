import { z } from "zod";

const departmentCategorySchema = z.object({
  id: z.string().uuid("Categoria inválida").optional(),
  name: z
    .string()
    .trim()
    .min(2, "Nome da categoria é obrigatório")
    .max(120, "Nome da categoria deve ter no máximo 120 caracteres"),
  description: z
    .string()
    .trim()
    .max(500, "Descrição da categoria deve ter no máximo 500 caracteres")
    .nullable()
    .optional(),
});

const departmentCategoriesSchema = z.array(departmentCategorySchema).max(50);

export const createDepartmentSchema = z.object({
  municipalityId: z.uuid().optional(),
  name: z
    .string()
    .trim()
    .min(2, "Nome da secretaria é obrigatório")
    .max(120, "Nome deve ter no máximo 120 caracteres"),
  description: z
    .string()
    .trim()
    .max(500, "Descrição deve ter no máximo 500 caracteres")
    .optional(),
  categories: departmentCategoriesSchema.optional(),
});

export const updateDepartmentSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    isActive: z.boolean().optional(),
    categories: departmentCategoriesSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Informe ao menos um campo para atualização",
  });

export const listDepartmentsQuerySchema = z.object({
  municipalityId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().max(120).optional(),
  isActive: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

export const departmentIdParamSchema = z.object({
  id: z.string().uuid("Secretaria inválida"),
});

export const listAvailableServiceCategoriesQuerySchema = z.object({
  city: z.string().trim().min(2, "Cidade inválida").max(120, "Cidade inválida"),
  state: z
    .string()
    .trim()
    .length(2, "Estado deve ter exatamente 2 letras")
    .transform((value) => value.toUpperCase()),
});
