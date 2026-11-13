import { z } from "zod";

export function birthDateToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
}

export const birthDateSchema = z.string()
  .date("Data de nascimento inválida")
  .refine((value) => value <= birthDateToday(), "A data de nascimento não pode estar no futuro.");
