import { z } from "zod";

export const createMunicipalitySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Nome da prefeitura/cidade é obrigatório")
    .max(120),
  state: z.string().trim().length(2, "Estado deve ter 2 letras"),
});

export const updateMunicipalitySchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  state: z.string().trim().length(2).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

export const listMunicipalitiesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().max(120).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

export const municipalityAvailabilityQuerySchema = z.object({
  city: z
    .string()
    .trim()
    .min(2, "Cidade é obrigatória")
    .max(120, "Cidade deve ter no máximo 120 caracteres"),
  state: z
    .string()
    .trim()
    .length(2, "Estado deve ter 2 letras")
    .transform((value) => value.toUpperCase()),
});

export const municipalityIdParamSchema = z.object({
  id: z.string().uuid("Município inválido"),
});
