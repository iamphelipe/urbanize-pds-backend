import { Router } from "express";
import { z } from "zod";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import { authMiddleware } from "../middlewares/authMiddleware";
import { roleMiddleware } from "../middlewares/roleMiddleware";
import { adminActionRateLimit } from "../middlewares/rateLimitMiddleware";

export const adminExecutorRoutes = Router();
const bodySchema = z.object({ departmentId: z.uuid() });

adminExecutorRoutes.patch("/users/executors/:userId/department", authMiddleware, roleMiddleware(["ADMIN"]), adminActionRateLimit, async (request, response) => {
  const userId = z.uuid().parse(request.params.userId);
  const { departmentId } = bodySchema.parse(request.body);
  await prisma.$transaction(async (tx) => {
    const [executor] = await tx.$queryRaw<{ departmentId: string | null; municipalityId: string | null }[]>`
      SELECT "municipalityId", "departmentId" FROM "User"
      WHERE id = ${userId} AND role = 'EXECUTOR'
      FOR UPDATE
    `;
    if (!executor) throw new AppError(404, "Executor não encontrado.");
    const department = await tx.department.findFirst({
      where: { id: departmentId, isActive: true, municipality: { status: "ACTIVE" } },
      select: { municipalityId: true },
    });
    if (!department) throw new AppError(404, "Selecione uma secretaria ativa.");
    if (executor.municipalityId && executor.municipalityId !== department.municipalityId) {
      throw new AppError(409, "Selecione uma secretaria do mesmo município do executor.");
    }
    if (executor.departmentId === departmentId) return;

    const pending = await tx.serviceRequestExecutor.findFirst({
      where: { executorId: userId, serviceRequest: { status: { notIn: ["COMPLETED", "CANCELED"] } } },
      select: { id: true },
    });
    if (pending) throw new AppError(409, "Retire o executor das solicitações em andamento antes de mudar sua secretaria.");

    await tx.user.update({
      where: { id: userId },
      data: { departmentId, municipalityId: department.municipalityId, sessionVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null }, data: { revokedAt: new Date() },
    });
  });
  response.json({ message: "Executor vinculado à secretaria." });
});
