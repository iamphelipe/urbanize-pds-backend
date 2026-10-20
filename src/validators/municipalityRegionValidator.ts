import { z } from "zod";

const municipalityRegionNameSchema = z
  .string()
  .trim()
  .min(2, "Nome do distrito é obrigatório")
  .max(120, "Nome do distrito deve ter no máximo 120 caracteres");

export const createMunicipalityRegionSchema = z.object({
  name: municipalityRegionNameSchema,
});

export const updateMunicipalityRegionSchema = z
  .object({
    name: municipalityRegionNameSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Informe ao menos um campo para atualização",
  });

export const listMunicipalityRegionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),

  search: z.string().trim().max(120).optional(),

  isActive: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

export const municipalityRegionIdParamSchema = z.object({
  id: z.string().uuid("Distrito inválido"),
});

export const listAvailableMunicipalityRegionsQuerySchema = z.object({
  city: z
    .string()
    .trim()
    .min(2, "Cidade ou distrito é obrigatório")
    .max(120, "Cidade ou distrito deve ter no máximo 120 caracteres"),

  district: z
    .string()
    .trim()
    .min(
      2,
      "Bairro ou distrito deve ter no mínimo 2 caracteres",
    )
    .max(
      120,
      "Bairro ou distrito deve ter no máximo 120 caracteres",
    )
    .optional(),

  state: z
    .string()
    .trim()
    .length(2, "Estado deve ter 2 letras")
    .transform((value) => value.toUpperCase()),
});