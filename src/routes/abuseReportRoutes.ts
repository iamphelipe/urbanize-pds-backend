import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import { authMiddleware } from "../middlewares/authMiddleware";
import { roleMiddleware } from "../middlewares/roleMiddleware";

export const abuseReportRoutes = Router();

const note = z.string().trim().min(10).max(500);
const reportBody = z.object({
  reason: z.enum(["SPAM", "FALSE_INFORMATION", "OFFENSIVE_CONTENT", "OTHER"]),
  note,
});
const reviewBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("DISMISS"), note }),
  z.object({ action: z.literal("SUSPEND"), note, days: z.union([z.literal(1), z.literal(7)]) }),
]);
const queueQuery = z.object({
  status: z.enum(["PENDING", "REVIEWED"]).default("PENDING"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

abuseReportRoutes.post(
  "/service-requests/:id/abuse-reports",
  authMiddleware,
  roleMiddleware(["MANAGER", "DEPARTMENT_MANAGER"]),
  async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    const body = reportBody.safeParse(req.body);
    if (!id.success || !body.success) {
      throw new AppError(400, "Selecione um motivo e escreva entre 10 e 500 caracteres.");
    }
    const { id: reporterId, municipalityId, departmentId, role } = req.user;
    if (!municipalityId || (role === "DEPARTMENT_MANAGER" && !departmentId)) {
      throw new AppError(403, "Seu perfil não tem vínculo para sinalizar esta solicitação.");
    }

    const request = await prisma.serviceRequest.findFirst({
      where: {
        id: id.data,
        municipalityId,
        ...(role === "DEPARTMENT_MANAGER" ? { departmentId } : {}),
        citizen: { is: { role: "CITIZEN" } },
      },
      select: { id: true },
    });
    if (!request) throw new AppError(404, "Solicitação de cidadão não encontrada.");

    try {
      await prisma.serviceRequestAbuseReport.create({
        data: { serviceRequestId: request.id, reporterId, ...body.data },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AppError(409, "Você já sinalizou esta solicitação.");
      }
      throw error;
    }
    res.status(201).json({ message: "Sinalização enviada ao Administrador." });
  },
);

abuseReportRoutes.get("/abuse-reports", authMiddleware, roleMiddleware(["ADMIN"]), async (req, res) => {
  const query = queueQuery.safeParse(req.query);
  if (!query.success) throw new AppError(400, "Filtro ou página inválida.");
  const { page, status } = query.data;
  const pageSize = 20;
  const items = await prisma.serviceRequestAbuseReport.findMany({
    where: { status: status === "PENDING" ? "PENDING" : { not: "PENDING" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize + 1,
    select: {
      id: true, status: true, reason: true, createdAt: true, note: true,
      decisionNote: true, reviewedAt: true, suspensionUntil: true,
      reviewer: { select: { name: true } },
      reporter: { select: { name: true, role: true } },
      serviceRequest: {
        select: {
          id: true, city: true, state: true, categoryName: true,
          citizen: { select: { name: true, role: true, requestSuspendedUntil: true } },
        },
      },
    },
  });
  res.json({ checkedAt: new Date().toISOString(), items: items.slice(0, pageSize), hasNext: items.length > pageSize && page < 10_000 });
});

abuseReportRoutes.post(
  "/abuse-reports/:id/review",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    const body = reviewBody.safeParse(req.body);
    if (!id.success || !body.success) {
      throw new AppError(400, "Informe a decisão e escreva entre 10 e 500 caracteres.");
    }
    const decision = body.data;
    const reviewedAt = new Date();
    const suspensionUntil = decision.action === "SUSPEND"
      ? new Date(reviewedAt.getTime() + decision.days * 86_400_000)
      : null;

    await prisma.$transaction(async (tx) => {
      const report = await tx.serviceRequestAbuseReport.findUnique({
        where: { id: id.data },
        select: { serviceRequest: { select: { citizenId: true } } },
      });
      if (!report) throw new AppError(404, "Sinalização não encontrada.");

      const updated = await tx.serviceRequestAbuseReport.updateMany({
        where: { id: id.data, status: "PENDING" },
        data: {
          status: suspensionUntil ? "SUSPENDED" : "DISMISSED",
          decisionNote: decision.note,
          reviewedAt,
          reviewerId: req.user.id,
          suspensionUntil,
        },
      });
      if (!updated.count) throw new AppError(409, "Esta sinalização já foi analisada.");

      if (suspensionUntil) {
        const citizenId = report.serviceRequest.citizenId;
        const citizens = citizenId && await tx.$queryRaw<{ requestSuspendedUntil: Date | null }[]>`
          SELECT "requestSuspendedUntil" FROM "User"
          WHERE "id" = ${citizenId} AND "role" = 'CITIZEN'
          FOR UPDATE
        `;
        if (!citizens || !citizens[0]) throw new AppError(409, "Este cadastro de cidadão não está mais disponível.");
        const currentUntil = citizens[0].requestSuspendedUntil;
        if (!currentUntil || currentUntil < suspensionUntil) {
          await tx.user.update({ where: { id: citizenId! }, data: { requestSuspendedUntil: suspensionUntil } });
        } else {
          await tx.serviceRequestAbuseReport.update({ where: { id: id.data }, data: { suspensionUntil: currentUntil } });
        }
      }
    });

    res.json({ message: suspensionUntil ? "Novos envios suspensos temporariamente." : "Sinalização arquivada." });
  },
);
