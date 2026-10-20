import type { Request, Response } from 'express';

import { getManagerDashboardStatsService } from '../services/managerDashboardService';

async function getManagerDashboardStats(
  request: Request,
  response: Response,
) {
  const municipalityId = request.user?.municipalityId;

  if (!municipalityId) {
    throw new Error('Município não encontrado para este gestor');
  }

  const stats = await getManagerDashboardStatsService({
    municipalityId,
  });

  return response.json(stats);
}

export { getManagerDashboardStats };