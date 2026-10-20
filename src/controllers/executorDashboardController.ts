import { Request, Response } from "express";
import { getExecutorDashboardStats } from "../services/executorDashboardService";

async function executorStats(request: Request, response: Response) {
  const result = await getExecutorDashboardStats(request.user!.id);

  return response.json(result);
}

export { executorStats };