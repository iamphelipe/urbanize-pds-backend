import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../errors/AppError";
import { managementReportQuery } from "../validators/managementReportValidator";
import {
  getManagementReport,
  getReportOptions,
  requireReportMunicipality,
} from "../services/managementReportService";
import {
  exportReportExcel,
  exportReportPdf,
  reportTitles,
} from "../services/managementReportExportService";

export async function managementReportOptions(
  request: Request,
  response: Response,
) {
  const municipalityId = requireReportMunicipality(request.user);
  response.setHeader("Cache-Control", "private, no-store");
  return response.json(await getReportOptions(municipalityId));
}
export async function managementReport(request: Request, response: Response) {
  const municipalityId = requireReportMunicipality(request.user);
  const filters = managementReportQuery.parse(request.query);
  response.setHeader("Cache-Control", "private, no-store");
  return response.json(await getManagementReport(municipalityId, filters));
}
export async function managementReportExport(
  request: Request,
  response: Response,
) {
  const municipalityId = requireReportMunicipality(request.user);
  const { report: kind, ...filters } = managementReportQuery
    .extend({
      report: z.enum(
        Object.keys(reportTitles) as [
          keyof typeof reportTitles,
          ...Array<keyof typeof reportTitles>,
        ],
      ),
    })
    .parse(request.query);
  const format = request.params.format;
  if (format !== "pdf" && format !== "xlsx")
    throw new AppError(400, "Formato de exportação inválido");
  const report = await getManagementReport(municipalityId, filters);
  const options = await getReportOptions(municipalityId);
  const content =
    format === "pdf"
      ? await exportReportPdf(report, options, kind)
      : await exportReportExcel(report, options, kind);
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Length", content.length);
  response.setHeader(
    "Content-Type",
    format === "pdf"
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  response.setHeader(
    "Content-Disposition",
    `attachment; filename="urbanize-${kind}-${filters.startDate}-${filters.endDate}.${format}"`,
  );
  // Generated binary Buffer only, with fixed PDF/XLSX MIME type, attachment and nosniff.
  // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
  return response.send(content);
}
