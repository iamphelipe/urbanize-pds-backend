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

async function lockCitizen(tx: Prisma.TransactionClient, citizenId: string | null) {
  if (!citizenId) throw new AppError(409, "Este cadastro de cidadão não está mais disponível.");
  const [citizen] = await tx.$queryRaw<{ requestSuspendedUntil: Date | null }[]>`
    SELECT "requestSuspendedUntil" FROM "User"
    WHERE "id" = ${citizenId} AND "role" = 'CITIZEN'
    FOR UPDATE
  `;
  if (!citizen) throw new AppError(409, "Este cadastro de cidadão não está mais disponível.");
  return { id: citizenId, ...citizen };
}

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
      revokedAt: true, revocationNote: true,
      revokedBy: { select: { name: true } },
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
  res.json({ checkedAt: new Date().toISOString(), canRevokeSuspensions: true, items: items.slice(0, pageSize), hasNext: items.length > pageSize && page < 10_000 });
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

      // Todas as mudanças de suspensão usam primeiro o mesmo lock do cidadão.
      const citizen = suspensionUntil ? await lockCitizen(tx, report.serviceRequest.citizenId) : null;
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

      if (suspensionUntil && citizen &&
        (!citizen.requestSuspendedUntil || citizen.requestSuspendedUntil < suspensionUntil)) {
        await tx.user.update({ where: { id: citizen.id }, data: { requestSuspendedUntil: suspensionUntil } });
      }
    });

    res.json({ message: suspensionUntil ? "Novos envios suspensos temporariamente." : "Sinalização arquivada." });
  },
);

abuseReportRoutes.post(
  "/abuse-reports/:id/revoke-suspension",
  authMiddleware,
  roleMiddleware(["ADMIN"]),
  async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    const body = z.object({ note }).safeParse(req.body);
    if (!id.success || !body.success) {
      throw new AppError(400, "Escreva uma justificativa de 10 a 500 caracteres.");
    }

    const remainingUntil = await prisma.$transaction(async (tx) => {
      const report = await tx.serviceRequestAbuseReport.findUnique({
        where: { id: id.data },
        select: { serviceRequest: { select: { citizenId: true } } },
      });
      if (!report) throw new AppError(404, "Sinalização não encontrada.");
      const citizen = await lockCitizen(tx, report.serviceRequest.citizenId);
      const now = new Date();
      const updated = await tx.serviceRequestAbuseReport.updateMany({
        where: { id: id.data, status: "SUSPENDED", revokedAt: null, suspensionUntil: { gt: now } },
        data: { revokedAt: now, revokedById: req.user.id, revocationNote: body.data.note },
      });
      if (!updated.count) throw new AppError(409, "Esta sinalização não tem uma suspensão ativa para revogar.");

      const { _max } = await tx.serviceRequestAbuseReport.aggregate({
        where: {
          status: "SUSPENDED", revokedAt: null, suspensionUntil: { gt: now },
          serviceRequest: { citizenId: citizen.id },
        },
        _max: { suspensionUntil: true },
      });
      await tx.user.update({
        where: { id: citizen.id },
        data: { requestSuspendedUntil: _max.suspensionUntil },
      });
      return _max.suspensionUntil;
    });

    res.json({
      message: remainingUntil
        ? "Suspensão revogada. O cidadão ainda tem outra suspensão ativa."
        : "Suspensão revogada. O cidadão já pode enviar novas solicitações.",
      remainingUntil,
    });
  },
);
