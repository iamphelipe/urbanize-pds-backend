import { ServiceRequestPriority, ServiceRequestStatus } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../errors/AppError";
import type { ReportFilters } from "../types/managementReports";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return (
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }, "Data inválida");
export const managementReportQuery = z
  .object({
    startDate: day,
    endDate: day,
    departmentId: z.uuid().optional(),
    categoryId: z.uuid().optional(),
    status: z.enum(ServiceRequestStatus).optional(),
    priority: z.enum(ServiceRequestPriority).optional(),
    regionId: z.uuid().optional(),
    district: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

export function reportPeriod(filters: ReportFilters, now = new Date()) {
  // All municipal calendar days use São Paulo time (UTC-03 in the supported years).
  const start = new Date(`${filters.startDate}T00:00:00-03:00`);
  const last = new Date(`${filters.endDate}T00:00:00-03:00`);
  const end = new Date(last.getTime() + 86_400_000);
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
  }).format(now);
  if (
    filters.startDate < "2020-01-01" ||
    filters.endDate > today ||
    days < 1 ||
    days > 366
  ) {
    throw new AppError(
      400,
      "Selecione um período válido de até 366 dias, entre 2020 e hoje",
    );
  }
  return {
    start,
    end,
    previousStart: new Date(start.getTime() - days * 86_400_000),
    days,
  };
}
