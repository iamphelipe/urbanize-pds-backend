import { z } from "zod";

export function birthDateToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
}

export function birthDateMinimum(now = new Date()) {
  const minimum = new Date(birthDateToday(now) + "T00:00:00.000Z");
  minimum.setUTCFullYear(minimum.getUTCFullYear() - 120);
  return minimum.toISOString().slice(0, 10);
}

export const birthDateSchema = z.string()
  .date("Data de nascimento inválida")
  .refine((value) => value <= birthDateToday(), "A data de nascimento não pode estar no futuro.")
  .refine((value) => value >= birthDateMinimum(), "A data de nascimento não pode indicar mais de 120 anos.");
