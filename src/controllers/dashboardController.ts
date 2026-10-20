import { Request, Response } from "express";

import { getAdminDashboardStats } from "../services/dashboardService";

async function adminStats(request: Request, response: Response) {
  const stats = await getAdminDashboardStats();

  return response.json(stats);
}

export { adminStats };