import {
  Prisma,
  ServiceRequestCompletionApprovalMethod,
  ServiceRequestCompletionStatus,
  ServiceRequestStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "../lib/prisma";
import { AppError } from "../errors/AppError";
import {
  departmentExecutionCompletionSchema,
  thirdPartyListQuerySchema,
  type DepartmentExecutionCompletionInput,
} from "../validators/departmentExecutionValidator";
import { cancelUploadRollbackTasks } from "./mediaStorageTaskService";
import { notifyServiceRequestStatusChanged } from "./notificationService";

type Actor = { id: string; role: string; municipalityId?: string; departmentId?: string };

const mutableStatuses: ServiceRequestStatus[] = [
  ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
  ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
  ServiceRequestStatus.IN_PROGRESS,
];

const userSelect = { id: true, name: true, role: true } satisfies Prisma.UserSelect;
const detailInclude = {
  secretaryExecutor: { select: userSelect },
  completions: {
    orderBy: { attemptNumber: "desc" },
    include: {
      images: true,
      executor: { select: userSelect },
      submittedBy: { select: userSelect },
      responsibleSecretary: { select: userSelect },
      reviewedBy: { select: userSelect },
    },
  },
} satisfies Prisma.ServiceRequestInclude;

function completionResponse(request: Prisma.ServiceRequestGetPayload<{ include: typeof detailInclude }>) {
  const { completions, ...rest } = request;
  return { ...rest, completion: completions[0] ?? null, completionAttempts: completions };
}

async function requireSecretary(tx: Prisma.TransactionClient, actor: Actor) {
  if (actor.role !== UserRole.DEPARTMENT_MANAGER || !actor.municipalityId || !actor.departmentId) {
    throw new AppError(403, "Ação disponível apenas para o secretário responsável");
  }
  const user = await tx.user.findFirst({
    where: {
      id: actor.id,
      role: UserRole.DEPARTMENT_MANAGER,
      isActive: true,
      municipalityId: actor.municipalityId,
      departmentId: actor.departmentId,
      municipality: { status: "ACTIVE" },
      department: { isActive: true, municipalityId: actor.municipalityId },
    },
    select: { ...userSelect, municipalityId: true, departmentId: true },
  });
  if (!user) throw new AppError(403, "Secretário, município ou secretaria indisponível");
  return user;
}

async function requireMutableRequest(tx: Prisma.TransactionClient, id: string, actor: Actor) {
  const request = await tx.serviceRequest.findFirst({
    where: { id, municipalityId: actor.municipalityId, departmentId: actor.departmentId },
    include: {
      executors: { include: { executor: { select: userSelect } } },
      completions: { where: { status: ServiceRequestCompletionStatus.PENDING }, select: { id: true } },
    },
  });
  if (!request) throw new AppError(404, "Solicitação não encontrada ou não pertence à sua secretaria");
  if (!mutableStatuses.includes(request.status) || request.completions.length) {
    throw new AppError(409, "Não é possível registrar a execução no status atual. Analise primeiro qualquer comprovação pendente.");
  }
  return request;
}

export async function assumeSecretaryExecution(serviceRequestId: string, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const secretary = await requireSecretary(tx, actor);
    const request = await requireMutableRequest(tx, serviceRequestId, actor);
    if (request.secretaryExecutorId && request.secretaryExecutorId !== actor.id) {
      throw new AppError(409, "Outro secretário já assumiu a execução desta solicitação");
    }
    if (request.secretaryExecutorId !== actor.id) {
      const claimed = await tx.serviceRequest.updateMany({
        where: { id: request.id, updatedAt: request.updatedAt, status: request.status, municipalityId: actor.municipalityId, departmentId: actor.departmentId },
        data: { status: ServiceRequestStatus.IN_PROGRESS, secretaryExecutorId: actor.id, secretaryExecutionStartedAt: new Date() },
      });
      if (claimed.count !== 1) throw new AppError(409, "A solicitação foi alterada. Atualize os dados e tente novamente.");
      await tx.serviceRequestHistory.create({
        data: {
          serviceRequestId: request.id, oldStatus: request.status, newStatus: ServiceRequestStatus.IN_PROGRESS,
          changedById: actor.id, note: `Execução assumida pelo secretário ${secretary.name}. A conclusão será declarada sob sua responsabilidade.`,
        },
      });
      if (request.status !== ServiceRequestStatus.IN_PROGRESS) {
        await notifyServiceRequestStatusChanged({
          serviceRequestId: request.id, citizenId: request.citizenId, municipalityId: request.municipalityId,
          oldStatus: request.status, newStatus: ServiceRequestStatus.IN_PROGRESS,
        }, tx);
      }
    }
    return completionResponse(await tx.serviceRequest.findUniqueOrThrow({ where: { id: request.id }, include: detailInclude }));
  });
}

export async function completeSecretaryExecution(
  serviceRequestId: string,
  actor: Actor,
  input: DepartmentExecutionCompletionInput,
  imageUrls: string[] = [],
  mediaStorageRollbackTaskIds?: string[],
) {
  // Revalidate at the service boundary, including explicit acceptance.
  const data = departmentExecutionCompletionSchema.parse({
    ...input, performedAt: input.performedAt.toISOString(),
  });
  if (imageUrls.length > 5) {
    throw new AppError(400, "Envie no máximo 5 fotos de comprovação da conclusão");
  }
  return prisma.$transaction(async (tx) => {
    const secretary = await requireSecretary(tx, actor);
    const request = await requireMutableRequest(tx, serviceRequestId, actor);
    const secretaryExecuted = data.origin !== "THIRD_PARTY";
    if (secretaryExecuted && request.secretaryExecutorId && request.secretaryExecutorId !== actor.id) {
      throw new AppError(409, "A execução foi assumida por outro secretário");
    }
    const declaredAt = new Date();
    const claimed = await tx.serviceRequest.updateMany({
      where: { id: request.id, updatedAt: request.updatedAt, status: request.status, municipalityId: actor.municipalityId, departmentId: actor.departmentId },
      data: {
        status: ServiceRequestStatus.COMPLETED,
        completedValidatedById: actor.id,
        completedValidatedAt: declaredAt,
        returnedReason: null,
        ...(secretaryExecuted && !request.secretaryExecutorId ? { secretaryExecutorId: actor.id } : {}),
      },
    });
    if (claimed.count !== 1) throw new AppError(409, "A solicitação foi alterada. Atualize os dados e tente novamente.");

    const thirdParty = data.origin === "SECRETARY" ? null : data.thirdPartyProviderId
      ? await tx.thirdPartyProvider.findFirst({ where: { id: data.thirdPartyProviderId, municipalityId: actor.municipalityId } })
      : await tx.thirdPartyProvider.create({
          data: { municipalityId: actor.municipalityId!, name: data.thirdPartyName!, document: data.thirdPartyDocument ?? null },
        });
    if (data.origin !== "SECRETARY" && !thirdParty) {
      throw new AppError(404, "Terceiro não encontrado no município");
    }
    const latest = await tx.serviceRequestCompletion.findFirst({
      where: { serviceRequestId: request.id }, orderBy: { attemptNumber: "desc" }, select: { attemptNumber: true },
    });
    await tx.serviceRequestCompletion.create({
      data: {
        serviceRequestId: request.id,
        attemptNumber: (latest?.attemptNumber ?? 0) + 1,
        executorId: secretaryExecuted ? actor.id : null,
        submittedById: actor.id,
        responsibleSecretaryId: actor.id,
        origin: data.origin,
        approvalMethod: ServiceRequestCompletionApprovalMethod.SECRETARY_DECLARATION,
        status: ServiceRequestCompletionStatus.APPROVED,
        reviewedById: null,
        reviewedAt: declaredAt,
        performedAt: data.performedAt,
        note: data.note,
        thirdPartyProviderId: thirdParty?.id ?? null,
        externalReference: data.externalReference || null,
        executionSnapshot: {
          declaredBy: { id: secretary.id, name: secretary.name, role: secretary.role },
          secretaryExecuted,
          thirdParty: thirdParty ? { id: thirdParty.id, name: thirdParty.name, document: thirdParty.document } : null,
          assignedExecutors: request.executors.map(({ executor }) => executor),
        },
        images: { create: imageUrls.map((imageUrl) => ({ imageUrl })) },
      },
    });
    await cancelUploadRollbackTasks(tx, mediaStorageRollbackTaskIds, imageUrls);
    const originLabel = data.origin === "SECRETARY" ? "pelo secretário"
      : data.origin === "THIRD_PARTY" ? `pelo terceiro ${thirdParty!.name}`
      : `pelo secretário em conjunto com ${thirdParty!.name}`;
    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: request.id, oldStatus: request.status, newStatus: ServiceRequestStatus.COMPLETED,
        changedById: actor.id,
        note: `Execução ${originLabel}, realizada em ${data.performedAt.toISOString()}. Conclusão declarada por ${secretary.name}, sob sua responsabilidade. ${data.note}`,
      },
    });
    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: request.id, oldStatus: ServiceRequestStatus.COMPLETED, newStatus: ServiceRequestStatus.COMPLETED,
        changedById: null,
        note: "Aprovação automática pelo sistema com base na declaração do secretário responsável, sem revisão independente.",
      },
    });
    await notifyServiceRequestStatusChanged({
      serviceRequestId: request.id, citizenId: request.citizenId, municipalityId: request.municipalityId,
      oldStatus: request.status, newStatus: ServiceRequestStatus.COMPLETED,
    }, tx);
    return completionResponse(await tx.serviceRequest.findUniqueOrThrow({ where: { id: request.id }, include: detailInclude }));
  });
}

async function requireProviderReader(actor: Actor) {
  if (!actor.municipalityId || !["MANAGER", "DEPARTMENT_MANAGER"].includes(actor.role)) {
    throw new AppError(403, "Você não tem permissão para consultar terceiros");
  }
  if (actor.role === "DEPARTMENT_MANAGER" && !actor.departmentId) {
    throw new AppError(403, "Secretário não vinculado a uma secretaria");
  }
  const reader = await prisma.user.findFirst({
    where: {
      id: actor.id, role: actor.role as UserRole, isActive: true,
      municipalityId: actor.municipalityId, municipality: { status: "ACTIVE" },
      ...(actor.role === "DEPARTMENT_MANAGER" ? { departmentId: actor.departmentId, department: { isActive: true } } : {}),
    },
    select: { id: true },
  });
  if (!reader) throw new AppError(403, "Usuário sem acesso ao cadastro de terceiros");
  return { municipalityId: actor.municipalityId, ...(actor.role === "DEPARTMENT_MANAGER" ? { departmentId: actor.departmentId } : {}) };
}

export async function listThirdPartyProviders(actor: Actor, query: unknown) {
  await requireProviderReader(actor);
  const { search, page, limit } = thirdPartyListQuerySchema.parse(query);
  const where = { municipalityId: actor.municipalityId, ...(search ? { name: { contains: search, mode: Prisma.QueryMode.insensitive } } : {}) };
  const [data, total] = await prisma.$transaction([
    prisma.thirdPartyProvider.findMany({ where, orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * limit, take: limit }),
    prisma.thirdPartyProvider.count({ where }),
  ]);
  return { data, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function listThirdPartyServiceHistory(providerId: string, actor: Actor) {
  const scope = await requireProviderReader(actor);
  const provider = await prisma.thirdPartyProvider.findFirst({ where: { id: providerId, municipalityId: actor.municipalityId } });
  if (!provider) throw new AppError(404, "Terceiro não encontrado no município");
  return prisma.serviceRequestCompletion.findMany({
    where: { thirdPartyProviderId: provider.id, serviceRequest: scope },
    orderBy: [{ performedAt: "desc" }, { id: "desc" }],
    take: 100,
    select: {
      id: true, performedAt: true, createdAt: true, note: true, externalReference: true,
      serviceRequest: { select: { id: true, categoryName: true, status: true, department: { select: { name: true } } } },
    },
  });
}
