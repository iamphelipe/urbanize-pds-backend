import type { Request, Response } from "express";

import { getDepartmentDashboardStatsService } from "../services/departmentDashboardService";

async function getDepartmentDashboardStats(
  request: Request,
  response: Response,
) {
  const municipalityId = request.user?.municipalityId;
  const departmentId = request.user?.departmentId;

  if (!municipalityId || !departmentId) {
    throw new Error(
      "Responsável não está vinculado a um município e uma secretaria",
    );
  }

  const stats = await getDepartmentDashboardStatsService({
    municipalityId,
    departmentId,
  });

  return response.json(stats);
}

export { getDepartmentDashboardStats };