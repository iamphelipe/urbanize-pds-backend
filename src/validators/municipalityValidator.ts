import { z } from "zod";
import { BRAZILIAN_STATES } from "../constants/brazilianStates";

const municipalityStateSchema = z.string().trim().toUpperCase().pipe(
  z.enum(BRAZILIAN_STATES, {
    error: "UF inválida. Selecione um estado brasileiro ou o Distrito Federal.",
  }),
);

export const createMunicipalitySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Nome da prefeitura/cidade é obrigatório")
    .max(120),
  state: municipalityStateSchema,
});

export const updateMunicipalitySchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  state: municipalityStateSchema.optional(),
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
  state: municipalityStateSchema,
});

export const municipalityIdParamSchema = z.object({
  id: z.string().uuid("Município inválido"),
});
