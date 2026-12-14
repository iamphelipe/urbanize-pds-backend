import { prisma } from "../lib/prisma";
import {
  MunicipalityRegionType,
  Prisma,
  ServiceRequestCompletionStatus,
  ServiceRequestPriority,
  ServiceRequestStatus,
  UserRole,
} from "@prisma/client";
import { AppError } from "../errors/AppError";
import { pendingServiceRequestStatuses } from "../constants/serviceRequestStatuses";
import { normalizeMunicipalityRegionName } from "./municipalityRegionService";
import { serviceRequestImageUrlToObjectKey } from "../storage/objectKey";
import {
  cancelUploadRollbackTasks,
  createDeleteObjectTask,
} from "./mediaStorageTaskService";
import { runMediaStorageWorkerOnce } from "../workers/mediaStorageWorker";
import {
  getAssignedExecutorRecipientIds,
  notifyExecutorsAssigned,
  notifyServiceRequestCompletionRejected,
  notifyServiceRequestCompletionSubmitted,
  notifyServiceRequestCreated,
  notifyServiceRequestPriorityChanged,
  notifyServiceRequestRouted,
  notifyServiceRequestStatusChanged,
} from "./notificationService";

interface ServiceRequestScopeUser {
  role: string;
  municipalityId?: string;
  departmentId?: string;
}

interface CreateServiceRequestData {
  description: string;
  categoryId?: string;
  clientRequestId?: string;
  imageUrls: string[];
  latitude: number;
  longitude: number;
  street: string;
  district: string;
  complement?: string;
  city: string;
  state: string;
  zipCode?: string;
  citizenId: string;
  mediaStorageRollbackTaskIds?: string[];
}

interface ListServiceRequestsFilters {
  page: number;
  limit: number;
  status?: ServiceRequestStatus;
  city?: string;
  district?: string;
  search?: string;
}

interface CompleteExecutorServiceRequestData {
  serviceRequestId: string;
  clientCompletionId?: string;
  requestUpdatedAt?: string;
  executorId: string;
  imageUrls: string[];
  note?: string;
  mediaStorageRollbackTaskIds?: string[];
}

interface ForwardServiceRequestData {
  serviceRequestId: string;
  departmentId: string;
  managerId: string;
  managerMunicipalityId: string;
  note?: string;
}

interface ReturnServiceRequestToManagerData {
  serviceRequestId: string;
  departmentManagerId: string;
  departmentManagerMunicipalityId: string;
  departmentManagerDepartmentId: string;
  reason: string;
}

interface ValidateDepartmentCompletionData {
  serviceRequestId: string;
  departmentManagerId: string;
  municipalityId: string;
  departmentId: string;
  note?: string;
}

interface RejectDepartmentCompletionData {
  serviceRequestId: string;
  departmentManagerId: string;
  municipalityId: string;
  departmentId: string;
  reason: string;
}

interface UpdateServiceRequestPriorityData {
  serviceRequestId: string;
  priority: ServiceRequestPriority;
  authUser: {
    id: string;
    role: string;
    municipalityId?: string;
    departmentId?: string;
  };
}

const citizenServiceRequestPublicSelect = {
  id: true,
  description: true,
  latitude: true,
  longitude: true,
  street: true,
  district: true,
  complement: true,
  city: true,
  state: true,
  zipCode: true,
  municipalityRegion: {
    select: {
      id: true,
      name: true,
    },
  },
  status: true,
  categoryId: true,
  categoryName: true,
  createdAt: true,
  updatedAt: true,
  images: {
    select: {
      id: true,
      imageUrl: true,
      createdAt: true,
    },
  },
} satisfies Prisma.ServiceRequestSelect;

function getTenantWhere(
  authUser: ServiceRequestScopeUser,
): Prisma.ServiceRequestWhereInput {
  if (authUser.role === "ADMIN") {
    return {};
  }

  if (authUser.role === "MANAGER") {
    if (!authUser.municipalityId) {
      throw new Error("Gestor não está vinculado a nenhum município");
    }

    return {
      municipalityId: authUser.municipalityId,
    };
  }

  if (authUser.role === "DEPARTMENT_MANAGER") {
    if (!authUser.municipalityId || !authUser.departmentId) {
      throw new Error(
        "Responsável não está vinculado a um município e uma secretaria",
      );
    }

    return {
      municipalityId: authUser.municipalityId,
      departmentId: authUser.departmentId,
    };
  }

  throw new Error("Você não tem permissão para acessar estes dados");
}

async function findIdempotentServiceRequest(
  data: Pick<
    CreateServiceRequestData,
    "clientRequestId" | "citizenId"
  >,
) {
  if (!data.clientRequestId) {
    return null;
  }

  return prisma.serviceRequest.findFirst({
    where: {
      clientRequestId: data.clientRequestId,
      citizenId: data.citizenId,
    },
    select: citizenServiceRequestPublicSelect,
  });
}

async function createServiceRequestWithMetadata(
  data: CreateServiceRequestData,
) {
  const existingServiceRequest =
    await findIdempotentServiceRequest(data);

  if (existingServiceRequest) {
    return {
      serviceRequest: existingServiceRequest,
      created: false,
    };
  }
  const categoryId = data.categoryId?.trim();
  if (!categoryId) {
    throw new AppError(400, "Selecione uma categoria antes de enviar a solicitação.");
  }
  const normalizedCity = data.city.trim().toLowerCase();
  const normalizedState = data.state.trim().toUpperCase();
  const normalizedLocation =
    normalizeMunicipalityRegionName(data.city);
  const normalizedDistrict =
    normalizeMunicipalityRegionName(data.district);

  const municipality = await prisma.municipality.findFirst({
    where: {
      name: {
        equals: normalizedCity,
        mode: "insensitive",
      },
      state: normalizedState,
      status: "ACTIVE",
      users: {
        some: {
          role: "MANAGER",
          isActive: true,
        },
      },
    },
    select: {
      id: true,
    },
  });

  let municipalityId =
    municipality?.id ?? null;

  let municipalityRegionId: string | null =
    null;

  if (municipalityId) {
    const districtMatch =
      await prisma.municipalityRegion.findFirst({
        where: {
          municipalityId,
          normalizedName: normalizedDistrict,
          isActive: true,
          type:
            MunicipalityRegionType.DISTRICT,
        },
        select: {
          id: true,
        },
      });

    municipalityRegionId =
      districtMatch?.id ?? null;
  }

  if (!municipalityId) {
    const districtMatches =
      await prisma.municipalityRegion.findMany({
        where: {
          normalizedName:
            normalizedLocation,
          isActive: true,
          type:
            MunicipalityRegionType.DISTRICT,
          municipality: {
            is: {
              state: normalizedState,
              status: "ACTIVE",
              users: {
                some: {
                  role: "MANAGER",
                  isActive: true,
                },
              },
            },
          },
        },
        select: {
          id: true,
          municipalityId: true,
        },
        take: 2,
      });

    if (districtMatches.length === 0) {
      throw new Error(
        "Esta cidade ainda não possui uma prefeitura ativa com gestor cadastrado no Urbanize",
      );
    }

    if (districtMatches.length > 1) {
      throw new Error(
        "Não foi possível identificar o município deste distrito com segurança",
      );
    }

    municipalityId =
      districtMatches[0].municipalityId;

    municipalityRegionId =
      districtMatches[0].id;
  }
  let serviceRequest;

  try {
    serviceRequest = await prisma.$transaction(async (tx) => {
    const [citizen] = await tx.$queryRaw<{ requestSuspendedUntil: Date | null }[]>`
      SELECT "requestSuspendedUntil" FROM "User"
      WHERE "id" = ${data.citizenId}
      FOR UPDATE
    `;
    if (citizen?.requestSuspendedUntil && citizen.requestSuspendedUntil > new Date()) {
      const until = new Intl.DateTimeFormat("pt-BR", {
        dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
      }).format(citizen.requestSuspendedUntil);
      throw new AppError(
        403,
        `Novos envios estão suspensos até ${until} (horário de Brasília). Você ainda pode acompanhar suas solicitações e falar com o suporte.`,
      );
    }

    const serviceCategory = categoryId !== "OTHER"
      ? await tx.serviceCategory.findFirst({
          where: {
            id: categoryId,
            municipalityId: municipalityId,
            isActive: true,
            department: {
              municipalityId: municipalityId,
              isActive: true,
            },
          },
          select: {
            id: true,
            name: true,
            departmentId: true,
            department: {
              select: {
                name: true,
              },
            },
          },
        })
      : null;

    if (categoryId !== "OTHER" && !serviceCategory) {
      throw new AppError(
        400,
        "Categoria não encontrada, inativa ou não pertence ao município informado",
      );
    }

    const created = await tx.serviceRequest.create({
      data: {
        description: data.description,
        clientRequestId: data.clientRequestId,
        categoryId: serviceCategory?.id ?? null,
        categoryName: serviceCategory?.name ?? "Outros",
        latitude: data.latitude,
        longitude: data.longitude,
        street: data.street,
        district: data.district,
        complement: data.complement,
        city: normalizedCity,
        state: normalizedState,
        zipCode: data.zipCode,
        citizenId: data.citizenId,
        municipalityId,
        municipalityRegionId,
      },
    });

    if (data.imageUrls.length > 0) {
      await tx.serviceRequestImage.createMany({
        data: data.imageUrls.map((imageUrl) => ({
          serviceRequestId: created.id,
          imageUrl,
        })),
      });
    }

    await cancelUploadRollbackTasks(
      tx,
      data.mediaStorageRollbackTaskIds,
      data.imageUrls,
    );

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: created.id,
        oldStatus: null,
        newStatus: created.status,
        changedById: data.citizenId,
      },
    });

    if (serviceCategory) {
      await tx.serviceRequest.update({
        where: {
          id: created.id,
        },
        data: {
          departmentId: serviceCategory.departmentId,
          forwardedAt: new Date(),
          status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
        },
      });

      await tx.serviceRequestHistory.create({
        data: {
          serviceRequestId: created.id,
          oldStatus: ServiceRequestStatus.RECEIVED,
          newStatus: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
          changedById: null,
          note:
            `Solicitação encaminhada automaticamente para ` +
            `${serviceCategory.department.name} com base na categoria informada.`,
        },
      });

      await notifyServiceRequestRouted(
        {
          serviceRequestId: created.id,
          municipalityId,
          departmentId: serviceCategory.departmentId,
        },
        tx,
      );
    }

    await notifyServiceRequestCreated(
      {
        serviceRequestId: created.id,
        citizenId: data.citizenId,
        municipalityId,
      },
      tx,
    );

    return tx.serviceRequest.findUnique({
      where: {
        id: created.id,
      },
      select: citizenServiceRequestPublicSelect,
    });
    });
  } catch (error) {
    if (
      data.clientRequestId &&
      error instanceof
        Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const existingServiceRequest =
        await findIdempotentServiceRequest(data);

      if (existingServiceRequest) {
        return {
          serviceRequest: existingServiceRequest,
          created: false,
        };
      }

      throw new AppError(
        409,
        "Identificador da solicitação já utilizado",
      );
    }

    throw error;
  }

  return {
    serviceRequest,
    created: true,
  };
}

async function createServiceRequest(
  data: CreateServiceRequestData,
) {
  const result =
    await createServiceRequestWithMetadata(data);

  return result.serviceRequest;
}

async function listMyServiceRequests(
  citizenId: string,
  filters: ListServiceRequestsFilters,
) {
  const { page, limit, status, city, district, search } = filters;

  const skip = (page - 1) * limit;

  const where: Prisma.ServiceRequestWhereInput = {
    citizenId,

    ...(status && { status }),

    ...(city && {
      city: {
        contains: city,
        mode: "insensitive",
      },
    }),

    ...(district && {
      district: {
        contains: district,
        mode: "insensitive",
      },
    }),

    ...(search && {
      OR: [
        {
          description: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          street: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          district: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          city: {
            contains: search,
            mode: "insensitive",
          },
        },
      ],
    }),
  };

  const [serviceRequests, total] = await Promise.all([
    prisma.serviceRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        createdAt: "desc",
      },
      select: citizenServiceRequestPublicSelect,
    }),

    prisma.serviceRequest.count({ where }),
  ]);

  return {
    data: serviceRequests,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function forwardServiceRequestToDepartment(
  data: ForwardServiceRequestData,
) {
  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id: data.serviceRequestId,
    },
    select: {
      id: true,
      status: true,
      citizenId: true,
      municipalityId: true,
      departmentId: true,
      updatedAt: true,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (serviceRequest.municipalityId !== data.managerMunicipalityId) {
    throw new AppError(
      403,
      "Você não tem permissão para encaminhar esta solicitação",
    );
  }

  if (serviceRequest.status !== ServiceRequestStatus.IN_ANALYSIS) {
    throw new AppError(
      409,
      "Não é possível encaminhar solicitações que não estejam em análise",
    );
  }

  const department = await prisma.department.findFirst({
    where: {
      id: data.departmentId,
      municipalityId: data.managerMunicipalityId,
      isActive: true,
      municipality: {
        status: "ACTIVE",
      },
    },
    select: {
      id: true,
      name: true,
    },
  });

  if (!department) {
    throw new AppError(
      404,
      "Secretaria não encontrada, inativa ou não pertence ao município",
    );
  }

  const forwardedAt = new Date();
  const nextStatus = ServiceRequestStatus.FORWARDED_TO_DEPARTMENT;

  return prisma.$transaction(async (tx) => {
    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequest.id,
        status: ServiceRequestStatus.IN_ANALYSIS,
        updatedAt: serviceRequest.updatedAt,
        municipalityId: data.managerMunicipalityId,
      },
      data: {
        departmentId: department.id,
        forwardedById: data.managerId,
        forwardedAt,
        returnedReason: null,
        secretaryExecutorId: null,
        secretaryExecutionStartedAt: null,
        status: nextStatus,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(
        409,
        "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
      );
    }

    await tx.serviceRequestExecutor.deleteMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      include: {
        department: {
          select: {
            id: true,
            name: true,
            isActive: true,
          },
        },
        forwardedBy: {
          select: {
            id: true,
            name: true,
            role: true,
          },
        },
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: serviceRequest.id,
        oldStatus: serviceRequest.status,
        newStatus: nextStatus,
        changedById: data.managerId,
        note: [`Solicitação encaminhada para ${department.name}.`, data.note]
          .filter(Boolean)
          .join(" "),
      },
    });

    await notifyServiceRequestRouted(
      {
        serviceRequestId: serviceRequest.id,
        municipalityId: serviceRequest.municipalityId,
        departmentId: department.id,
      },
      tx,
    );

    await notifyServiceRequestStatusChanged(
      {
        serviceRequestId: serviceRequest.id,
        citizenId: serviceRequest.citizenId,
        municipalityId: serviceRequest.municipalityId,
        oldStatus: serviceRequest.status,
        newStatus: nextStatus,
      },
      tx,
    );

    return updated;
  });
}

async function returnServiceRequestToManager(
  data: ReturnServiceRequestToManagerData,
) {
  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id: data.serviceRequestId,
    },
    select: {
      id: true,
      status: true,
      citizenId: true,
      municipalityId: true,
      departmentId: true,
      updatedAt: true,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (
    serviceRequest.municipalityId !== data.departmentManagerMunicipalityId ||
    serviceRequest.departmentId !== data.departmentManagerDepartmentId
  ) {
    throw new AppError(
      403,
      "Você não tem permissão para devolver solicitação de outra secretaria",
    );
  }

  const returnableStatuses: ServiceRequestStatus[] = [
    "FORWARDED_TO_DEPARTMENT",
    "ASSIGNED_TO_EXECUTOR",
  ];

  if (!returnableStatuses.includes(serviceRequest.status)) {
    throw new AppError(
      409,
      `Não é possível devolver uma solicitação no status ${serviceRequest.status}`,
    );
  }

  const normalizedReason = data.reason.trim();
  const nextStatus = ServiceRequestStatus.RETURNED;

  return prisma.$transaction(async (tx) => {
    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequest.id,
        status: serviceRequest.status,
        updatedAt: serviceRequest.updatedAt,
        municipalityId: data.departmentManagerMunicipalityId,
        departmentId: data.departmentManagerDepartmentId,
      },
      data: {
        status: nextStatus,
        returnedReason: normalizedReason,
        departmentId: null,
        secretaryExecutorId: null,
        secretaryExecutionStartedAt: null,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(
        409,
        "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
      );
    }

    await tx.serviceRequestExecutor.deleteMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      include: {
        forwardedBy: {
          select: {
            id: true,
            name: true,
            role: true,
          },
        },
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: serviceRequest.id,
        oldStatus: serviceRequest.status,
        newStatus: nextStatus,
        changedById: data.departmentManagerId,
        note: `Solicitação devolvida pela secretaria. Motivo: ${normalizedReason}`,
      },
    });

    await notifyServiceRequestStatusChanged(
      {
        serviceRequestId: serviceRequest.id,
        citizenId: serviceRequest.citizenId,
        municipalityId: serviceRequest.municipalityId,
        oldStatus: serviceRequest.status,
        newStatus: nextStatus,
      },
      tx,
    );

    return updated;
  });
}

const allowedStatusTransitions: Record<
  ServiceRequestStatus,
  ServiceRequestStatus[]
> = {
  RECEIVED: ["IN_ANALYSIS", "CANCELED"],
  IN_ANALYSIS: ["CANCELED"],
  FORWARDED_TO_DEPARTMENT: [],
  TEAM_ASSIGNED: ["IN_PROGRESS", "CANCELED"],
  ASSIGNED_TO_EXECUTOR: [],
  IN_PROGRESS: ["COMPLETED", "CANCELED"],
  WAITING_DEPARTMENT_VALIDATION: [],
  COMPLETED: [],
  RETURNED: ["IN_ANALYSIS", "CANCELED"],
  CANCELED: [],
};

async function updateServiceRequestStatus(
  id: string,
  status: ServiceRequestStatus,
  changedBy: {
    id: string;
    role: string;
    municipalityId?: string;
  },
  note?: string,
) {
  if (status === ServiceRequestStatus.COMPLETED) {
    throw new AppError(
      400,
      "A conclusão do serviço deve ser registrada pelo executor atribuído e enviada para validação da secretaria.",
    );
  }

  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (
    changedBy.role !== UserRole.ADMIN &&
    changedBy.role !== UserRole.MANAGER &&
    changedBy.role !== UserRole.EXECUTOR
  ) {
    throw new AppError(403, "Você não tem permissão para alterar status");
  }

  if (changedBy.role === UserRole.EXECUTOR) {
    const isAssigned = await prisma.serviceRequestExecutor.findFirst({
      where: {
        serviceRequestId: id,
        executorId: changedBy.id,
      },
      select: {
        id: true,
      },
    });

    if (!isAssigned) {
      throw new AppError(
        403,
        "Você não tem permissão para alterar esta solicitação",
      );
    }

    const executorAllowedTransitions: Record<
      ServiceRequestStatus,
      ServiceRequestStatus[]
    > = {
      RECEIVED: [],
      IN_ANALYSIS: [],
      FORWARDED_TO_DEPARTMENT: [],
      TEAM_ASSIGNED: [ServiceRequestStatus.IN_PROGRESS],
      ASSIGNED_TO_EXECUTOR: [ServiceRequestStatus.IN_PROGRESS],
      IN_PROGRESS: [],
      WAITING_DEPARTMENT_VALIDATION: [],
      COMPLETED: [],
      RETURNED: [],
      CANCELED: [],
    };

    const allowedNextStatuses =
      executorAllowedTransitions[serviceRequest.status];

    if (!allowedNextStatuses.includes(status)) {
      throw new AppError(
        409,
        `EXECUTOR não pode alterar o status de ${serviceRequest.status} para ${status}`,
      );
    }

    return prisma.$transaction(async (tx) => {
      const claimedRequest = await tx.serviceRequest.updateMany({
        where: {
          id,
          status: serviceRequest.status,
          updatedAt: serviceRequest.updatedAt,
          executors: {
            some: {
              executorId: changedBy.id,
            },
          },
        },
        data: {
          status,
        },
      });

      if (claimedRequest.count !== 1) {
        throw new AppError(
          409,
          "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
        );
      }

      const updated = await tx.serviceRequest.findUniqueOrThrow({
        where: {
          id,
        },
      });

      await tx.serviceRequestHistory.create({
        data: {
          serviceRequestId: id,
          oldStatus: serviceRequest.status,
          newStatus: status,
          changedById: changedBy.id,
          note,
        },
      });

      const executorIds =
        status === ServiceRequestStatus.CANCELED
          ? await getAssignedExecutorRecipientIds(id, tx)
          : [];

      await notifyServiceRequestStatusChanged(
        {
          serviceRequestId: id,
          citizenId: serviceRequest.citizenId,
          municipalityId: serviceRequest.municipalityId,
          oldStatus: serviceRequest.status,
          newStatus: status,
          executorIds,
        },
        tx,
      );

      return updated;
    });
  }

  let managerMunicipalityId: string | undefined;

  if (changedBy.role === UserRole.MANAGER) {
    managerMunicipalityId = changedBy.municipalityId;

    if (!managerMunicipalityId) {
      throw new AppError(403, "Gestor não está vinculado a nenhum município");
    }

    if (serviceRequest.municipalityId !== managerMunicipalityId) {
      throw new AppError(
        403,
        "Você não tem permissão para alterar esta solicitação",
      );
    }
  }

  const allowedNextStatuses = allowedStatusTransitions[serviceRequest.status];

  if (!allowedNextStatuses.includes(status)) {
    throw new AppError(
      409,
      `Não é permitido alterar o status de ${serviceRequest.status} para ${status}`,
    );
  }

  return prisma.$transaction(async (tx) => {
    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id,
        status: serviceRequest.status,
        updatedAt: serviceRequest.updatedAt,
        ...(managerMunicipalityId
          ? {
              municipalityId: managerMunicipalityId,
            }
          : {}),
      },
      data: {
        status,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(
        409,
        "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
      );
    }

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id,
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: id,
        oldStatus: serviceRequest.status,
        newStatus: status,
        changedById: changedBy.id,
        note,
      },
    });

    const executorIds =
      status === ServiceRequestStatus.CANCELED
        ? await getAssignedExecutorRecipientIds(id, tx)
        : [];

    await notifyServiceRequestStatusChanged(
      {
        serviceRequestId: id,
        citizenId: serviceRequest.citizenId,
        municipalityId: serviceRequest.municipalityId,
        oldStatus: serviceRequest.status,
        newStatus: status,
        executorIds,
      },
      tx,
    );

    return updated;
  });
}

async function updateServiceRequestPriority(
  data: UpdateServiceRequestPriorityData,
) {
  if (
    data.authUser.role !== "MANAGER" &&
    data.authUser.role !== "DEPARTMENT_MANAGER"
  ) {
    throw new AppError(
      403,
      "Você não tem permissão para alterar a prioridade desta solicitação",
    );
  }

  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id: data.serviceRequestId,
    },
    select: {
      id: true,
      status: true,
      priority: true,
      municipalityId: true,
      departmentId: true,
      updatedAt: true,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (data.authUser.role === "MANAGER") {
    if (!data.authUser.municipalityId) {
      throw new AppError(403, "Gestor não está vinculado a nenhum município");
    }

    if (serviceRequest.municipalityId !== data.authUser.municipalityId) {
      throw new AppError(
        403,
        "Você não tem permissão para alterar a prioridade desta solicitação",
      );
    }
  }

  if (data.authUser.role === "DEPARTMENT_MANAGER") {
    if (!data.authUser.municipalityId || !data.authUser.departmentId) {
      throw new AppError(
        403,
        "Responsável não está vinculado a um município e uma secretaria",
      );
    }

    if (
      serviceRequest.municipalityId !== data.authUser.municipalityId ||
      serviceRequest.departmentId !== data.authUser.departmentId
    ) {
      throw new AppError(
        403,
        "Você não tem permissão para alterar a prioridade desta solicitação",
      );
    }
  }

  const immutableStatuses: ServiceRequestStatus[] = [
    ServiceRequestStatus.COMPLETED,
    ServiceRequestStatus.CANCELED,
  ];

  if (immutableStatuses.includes(serviceRequest.status)) {
    throw new AppError(
      409,
      "Não é possível alterar a prioridade de uma solicitação concluída ou cancelada",
    );
  }

  if (serviceRequest.priority === data.priority) {
    throw new AppError(
      409,
      "Não é possível alterar a prioridade para o valor atual",
    );
  }

  return prisma.$transaction(async (tx) => {
    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequest.id,
        status: serviceRequest.status,
        priority: serviceRequest.priority,
        updatedAt: serviceRequest.updatedAt,
        ...(data.authUser.role === "MANAGER"
          ? {
              municipalityId: data.authUser.municipalityId!,
            }
          : {
              municipalityId: data.authUser.municipalityId!,
              departmentId: data.authUser.departmentId!,
            }),
      },
      data: {
        priority: data.priority,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(
        409,
        "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
      );
    }

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: serviceRequest.id,
        oldStatus: serviceRequest.status,
        newStatus: serviceRequest.status,
        changedById: data.authUser.id,
        note: `Prioridade alterada de ${serviceRequest.priority} para ${data.priority}.`,
      },
    });

    await notifyServiceRequestPriorityChanged(
      {
        serviceRequestId: serviceRequest.id,
        municipalityId: serviceRequest.municipalityId,
        oldPriority: serviceRequest.priority,
        newPriority: data.priority,
      },
      tx,
    );

    return updated;
  });
}

async function assignExecutorsToServiceRequest(
  id: string,
  executorIds: string[],
  changedBy: {
    id: string;
    role: string;
    municipalityId?: string;
    departmentId?: string;
  },
) {
  if (changedBy.role !== "DEPARTMENT_MANAGER") {
    throw new AppError(403, "Você não tem permissão para atribuir executores");
  }

  if (!changedBy.municipalityId || !changedBy.departmentId) {
    throw new AppError(
      403,
      "Responsável não está vinculado a um município e uma secretaria",
    );
  }

  const uniqueExecutorIds = [...new Set(executorIds)];

  if (uniqueExecutorIds.length === 0) {
    throw new AppError(400, "Selecione pelo menos um executor");
  }

  if (uniqueExecutorIds.length !== executorIds.length) {
    throw new AppError(400, "Não repita executores na atribuição");
  }

  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id,
    },
    select: {
      id: true,
      status: true,
      citizenId: true,
      municipalityId: true,
      departmentId: true,
      updatedAt: true,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (
    serviceRequest.municipalityId !== changedBy.municipalityId ||
    serviceRequest.departmentId !== changedBy.departmentId
  ) {
    throw new AppError(
      403,
      "Você não tem permissão para atribuir esta solicitação",
    );
  }

  const allowedStatuses: ServiceRequestStatus[] = [
    ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    ServiceRequestStatus.IN_PROGRESS,
  ];

  if (!allowedStatuses.includes(serviceRequest.status)) {
    throw new AppError(
      409,
      "Não é possível atribuir executores no status atual da solicitação",
    );
  }

  const nextStatus =
    serviceRequest.status === ServiceRequestStatus.IN_PROGRESS
      ? ServiceRequestStatus.IN_PROGRESS
      : ServiceRequestStatus.ASSIGNED_TO_EXECUTOR;

  return prisma.$transaction(async (tx) => {
    const lockedRequest = await tx.serviceRequest.updateMany({
      where: {
        id,
        status: serviceRequest.status,
        municipalityId: changedBy.municipalityId,
        departmentId: changedBy.departmentId,
        updatedAt: serviceRequest.updatedAt,
      },
      data: {
        status: nextStatus,
      },
    });

    if (lockedRequest.count !== 1) {
      throw new AppError(409, "A solicitação foi alterada por outra operação");
    }

    const executors = await tx.user.findMany({
      where: {
        id: {
          in: uniqueExecutorIds,
        },
        role: UserRole.EXECUTOR,
        isActive: true,
        municipalityId: changedBy.municipalityId,
        departmentId: changedBy.departmentId,
      },
      select: {
        id: true,
        name: true,
      },
    });

    if (executors.length !== uniqueExecutorIds.length) {
      throw new AppError(
        400,
        "Um ou mais executores são inválidos, inativos ou não pertencem à secretaria",
      );
    }

    const existingAssignments = await tx.serviceRequestExecutor.findMany({
      where: {
        serviceRequestId: id,
      },
      select: {
        executorId: true,
      },
    });
    const existingExecutorIds = new Set(
      existingAssignments.map((assignment) => assignment.executorId),
    );
    const newlyAssignedExecutorIds = executors
      .map((executor) => executor.id)
      .filter((executorId) => !existingExecutorIds.has(executorId));

    await tx.serviceRequestExecutor.deleteMany({
      where: {
        serviceRequestId: id,
      },
    });

    await tx.serviceRequestExecutor.createMany({
      data: executors.map((executor) => ({
        serviceRequestId: id,
        executorId: executor.id,
        assignedById: changedBy.id,
      })),
    });

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id,
      },
      include: {
        department: {
          select: {
            id: true,
            name: true,
          },
        },
        executors: {
          include: {
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
                role: true,
                departmentId: true,
              },
            },
          },
        },
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: id,
        oldStatus: serviceRequest.status,
        newStatus: nextStatus,
        changedById: changedBy.id,
        note: `Executores atribuídos pela secretaria: ${executors
          .map((executor) => executor.name)
          .join(", ")}.`,
      },
    });

    await notifyExecutorsAssigned(
      {
        serviceRequestId: id,
        municipalityId: serviceRequest.municipalityId,
        executorIds: newlyAssignedExecutorIds,
      },
      tx,
    );

    if (nextStatus !== serviceRequest.status) {
      await notifyServiceRequestStatusChanged(
        {
          serviceRequestId: id,
          citizenId: serviceRequest.citizenId,
          municipalityId: serviceRequest.municipalityId,
          oldStatus: serviceRequest.status,
          newStatus: nextStatus,
        },
        tx,
      );
    }

    return updated;
  });
}

async function findServiceRequestById(
  id: string,
  authUser: {
    id: string;
    role: string;
    municipalityId?: string;
    departmentId?: string;
  },
) {
  if (authUser.role === UserRole.CITIZEN) {
    const citizenServiceRequest = await prisma.serviceRequest.findUnique({
      where: { id },
      select: {
        citizenId: true,
        ...citizenServiceRequestPublicSelect,
      },
    });

    if (!citizenServiceRequest) {
      throw new AppError(404, "Solicitação de serviço não encontrada");
    }

    const { citizenId, ...publicServiceRequest } = citizenServiceRequest;

    if (citizenId !== authUser.id) {
      throw new AppError(403, "Você não tem permissão para acessar esta solicitação");
    }

    return publicServiceRequest;
  }

  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: { id },
    include: {
      images: true,
      secretaryExecutor: { select: { id: true, name: true, role: true } },

      municipalityRegion: {
        select: {
          id: true,
          name: true,
        },
      },

      citizen: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
        },
      },

      completions: {
        orderBy: {
          attemptNumber: "desc",
        },
        include: {
          images: true,
          submittedBy: { select: { id: true, name: true, role: true } },
          responsibleSecretary: { select: { id: true, name: true, role: true } },
          executor: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              role: true,
            },
          },
          reviewedBy: {
            select: {
              id: true,
              name: true,
              role: true,
            },
          },
        },
      },

      executors: {
        include: {
          executor: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              role: true,
            },
          },
          assignedBy: {
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
            },
          },
        },
      },

      department: {
        select: {
          id: true,
          name: true,
          isActive: true,
        },
      },

      forwardedBy: {
        select: {
          id: true,
          name: true,
          role: true,
        },
      },

      completedValidatedBy: {
        select: {
          id: true,
          name: true,
          role: true,
        },
      },
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (authUser.role === UserRole.EXECUTOR) {
    const isAssigned = serviceRequest.executors.some(
      (item) => item.executorId === authUser.id,
    );

    if (!isAssigned) {
      throw new AppError(403, "Você não tem permissão para acessar esta solicitação");
    }
  }

  if (
    authUser.role === UserRole.MANAGER &&
    serviceRequest.municipalityId !== authUser.municipalityId
  ) {
    throw new AppError(403, "Você não tem permissão para acessar esta solicitação");
  }

  if (
    authUser.role === UserRole.DEPARTMENT_MANAGER &&
    (!authUser.municipalityId ||
      serviceRequest.municipalityId !== authUser.municipalityId ||
      !authUser.departmentId ||
      serviceRequest.departmentId !== authUser.departmentId)
  ) {
    throw new AppError(403, "Você não tem permissão para acessar esta solicitação");
  }

  const { completions, ...serviceRequestWithoutCompletions } = serviceRequest;

  const visibleCompletions = authUser.role === UserRole.EXECUTOR
    ? completions.map((completion) => {
        const snapshot = completion.executionSnapshot;
        const object = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : null;
        const thirdParty = object?.thirdParty;
        const thirdPartyObject = thirdParty && typeof thirdParty === "object" && !Array.isArray(thirdParty) ? thirdParty : null;
        return {
          ...completion,
          externalReference: null,
          executionSnapshot: object ? {
            declaredBy: object.declaredBy ?? null,
            secretaryExecuted: object.secretaryExecuted ?? false,
            thirdParty: thirdPartyObject ? { id: thirdPartyObject.id ?? null, name: thirdPartyObject.name ?? null } : null,
          } : null,
        };
      })
    : completions;

  return {
    ...serviceRequestWithoutCompletions,
    completion: visibleCompletions[0] ?? null,
    completionAttempts: visibleCompletions,
  };
}

async function listServiceRequestsService({
  page,
  limit,
  status,
  categoryId,
  priority,
  city,
  district,
  search,
  municipalityId,
  role,
  departmentId,
}: Omit<ListServiceRequestsFilters, "status"> & {
  status?: ServiceRequestStatus | "PENDING";
  categoryId?: string;
  priority?: ServiceRequestPriority;
  municipalityId?: string;
  departmentId?: string;
  role: string;
}) {
  const skip = (page - 1) * limit;

  const where: Prisma.ServiceRequestWhereInput = {
    ...getTenantWhere({ role, municipalityId, departmentId }),

    ...(status && {
      status: status === "PENDING" ? { in: pendingServiceRequestStatuses } : status,
    }),

    ...(categoryId && { categoryId: categoryId === "OTHER" ? null : categoryId }),

    ...(priority && { priority }),

    ...(city && {
      city: {
        contains: city,
        mode: "insensitive",
      },
    }),

    ...(district && {
      district: {
        contains: district,
        mode: "insensitive",
      },
    }),

    ...(search && {
      OR: [
        {
          description: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          street: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          district: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          city: {
            contains: search,
            mode: "insensitive",
          },
        },
      ],
    }),
  };

  const [serviceRequests, total] = await Promise.all([
    prisma.serviceRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        createdAt: "desc",
      },
      include: {
        images: true,
        municipalityRegion: {
          select: {
            id: true,
            name: true,
          },
        },
        department: {
          select: {
            id: true,
            name: true,
            isActive: true,
          },
        },
        citizen: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    }),

    prisma.serviceRequest.count({ where }),
  ]);

  return {
    data: serviceRequests,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function listServiceRequestHistory(
  serviceRequestId: string,
  authUser: {
    id: string;
    role: string;
    municipalityId?: string;
    departmentId?: string;
  },
) {
  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id: serviceRequestId,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (authUser.role === UserRole.EXECUTOR) {
    const isAssigned = await prisma.serviceRequestExecutor.findFirst({
      where: {
        serviceRequestId,
        executorId: authUser.id,
      },
    });

    if (!isAssigned) {
      throw new AppError(403, "Você não tem permissão para acessar este histórico");
    }
  }

  if (
    authUser.role === UserRole.MANAGER &&
    serviceRequest.municipalityId !== authUser.municipalityId
  ) {
    throw new AppError(403, "Você não tem permissão para acessar este histórico");
  }

  if (authUser.role === UserRole.DEPARTMENT_MANAGER) {
    if (!authUser.municipalityId || !authUser.departmentId) {
      throw new AppError(
        403,
        "Responsável não está vinculado a um município e uma secretaria",
      );
    }

    if (
      serviceRequest.municipalityId !== authUser.municipalityId ||
      serviceRequest.departmentId !== authUser.departmentId
    ) {
      throw new AppError(
        403,
        "Você não tem permissão para acessar o histórico desta solicitação",
      );
    }
  }

  if (
    authUser.role === UserRole.CITIZEN &&
    serviceRequest.citizenId !== authUser.id
  ) {
    throw new AppError(403, "Você não tem permissão para acessar este histórico");
  }

  if (authUser.role === UserRole.CITIZEN) {
    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId,
      },
      orderBy: {
        createdAt: "asc",
      },
      select: {
        id: true,
        oldStatus: true,
        newStatus: true,
        createdAt: true,
      },
    });

    return histories.map((history) => ({
      id: history.id,
      oldStatus: history.oldStatus,
      newStatus: history.newStatus,
      description:
        history.oldStatus === null
          ? "Solicitação criada"
          : history.oldStatus === history.newStatus
            ? "Solicitação atualizada"
            : "Andamento da solicitação atualizado",
      createdAt: history.createdAt,
    }));
  }

  const histories = await prisma.serviceRequestHistory.findMany({
    where: {
      serviceRequestId,
    },
    orderBy: {
      createdAt: "asc",
    },
    include: {
      changedBy: {
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
        },
      },
    },
  });

  return histories.map((history) => ({
    id: history.id,
    oldStatus: history.oldStatus,
    newStatus: history.newStatus,
    note: history.note,
    description:
      history.oldStatus === null
        ? "Solicitação criada"
        : history.oldStatus === history.newStatus
          ? history.note || "Solicitação atualizada"
          : `Status alterado de ${history.oldStatus} para ${history.newStatus}`,
    changedBy: history.changedBy,
    createdAt: history.createdAt,
  }));
}

async function listServiceRequestsMap(
  filters: {
    status?: ServiceRequestStatus;
    categoryId?: string | "OTHER";
    city?: string;
  },
  authUser: ServiceRequestScopeUser,
) {
  const { status, categoryId, city } = filters;

  const where: Prisma.ServiceRequestWhereInput = {
    ...getTenantWhere(authUser),
    ...(status && { status }),
    ...(categoryId === "OTHER"
      ? {
          categoryId: null,
          categoryName: "Outros",
        }
      : categoryId
        ? { categoryId }
        : {}),
    ...(city && {
      city: {
        contains: city,
        mode: "insensitive",
      },
    }),
  };

  const serviceRequests = await prisma.serviceRequest.findMany({
    where,
    select: {
      id: true,
      latitude: true,
      longitude: true,
      status: true,
      categoryId: true,
      categoryName: true,
      priority: true,
      departmentId: true,
      department: {
        select: {
          id: true,
          name: true,
        },
      },
      municipalityRegion: {
        select: {
          id: true,
          name: true,
        },
      },
      district: true,
      city: true,
      createdAt: true,
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return serviceRequests.map((serviceRequest) => ({
    ...serviceRequest,
    latitude: serviceRequest.latitude.toNumber(),
    longitude: serviceRequest.longitude.toNumber(),
  }));
}

async function getServiceRequestStats(authUser: ServiceRequestScopeUser) {
  const where: Prisma.ServiceRequestWhereInput = {
    ...getTenantWhere(authUser),
  };

  const [
    total,
    received,
    inAnalysis,
    forwardedToDepartment,
    assignedToExecutor,
    inProgress,
    waitingDepartmentValidation,
    returned,
    completed,
    canceled,
    byCategory,
  ] = await Promise.all([
    prisma.serviceRequest.count({
      where,
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.RECEIVED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.IN_ANALYSIS,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: {
          in: [
            ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
            ServiceRequestStatus.TEAM_ASSIGNED,
          ],
        },
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.IN_PROGRESS,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.RETURNED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.COMPLETED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...where,
        status: ServiceRequestStatus.CANCELED,
      },
    }),

    prisma.serviceRequest.groupBy({
      by: ["categoryName"],
      where,
      _count: {
        categoryName: true,
      },
    }),
  ]);

  return {
    total,
    received,
    inAnalysis,
    forwardedToDepartment,
    assignedToExecutor,

    // Compatibilidade temporária com o contrato anterior.
    teamAssigned: assignedToExecutor,

    inProgress,
    waitingDepartmentValidation,
    returned,
    completed,
    canceled,
    byCategory: byCategory.map((item) => ({
      categoryName: item.categoryName,
      total: item._count.categoryName,
    })),
  };
}

async function getServiceRequestLocationStats(
  authUser: ServiceRequestScopeUser,
) {
  const where: Prisma.ServiceRequestWhereInput = {
    ...getTenantWhere(authUser),
  };

  const [byCity, byDistrict] = await Promise.all([
    prisma.serviceRequest.groupBy({
      by: ["city"],
      where,
      _count: {
        city: true,
      },
      orderBy: {
        _count: {
          city: "desc",
        },
      },
    }),

    prisma.serviceRequest.groupBy({
      by: ["district"],
      where,
      _count: {
        district: true,
      },
      orderBy: {
        _count: {
          district: "desc",
        },
      },
    }),
  ]);

  return {
    byCity: byCity.map((item) => ({
      city: item.city,
      total: item._count.city,
    })),

    byDistrict: byDistrict.map((item) => ({
      district: item.district,
      total: item._count.district,
    })),
  };
}

async function getServiceRequestMonthlyStats(
  authUser: ServiceRequestScopeUser,
) {
  const result = await prisma.serviceRequest.groupBy({
    by: ["createdAt"],
    where: getTenantWhere(authUser),
    _count: {
      id: true,
    },
    orderBy: {
      createdAt: "asc",
    },
  });

  const monthlyMap = new Map<string, number>();

  result.forEach((item) => {
    const month = item.createdAt.toISOString().slice(0, 7);

    monthlyMap.set(month, (monthlyMap.get(month) ?? 0) + item._count.id);
  });

  return Array.from(monthlyMap.entries()).map(([month, total]) => ({
    month,
    total,
  }));
}

async function listAllServiceRequestImages(authUser: ServiceRequestScopeUser) {
  const images = await prisma.serviceRequestImage.findMany({
    where: {
      serviceRequest: getTenantWhere(authUser),
    },

    orderBy: {
      createdAt: "desc",
    },

    include: {
      serviceRequest: {
        select: {
          id: true,
          description: true,
          status: true,
          categoryId: true,
          categoryName: true,
          city: true,
          district: true,
          createdAt: true,
        },
      },
    },
  });

  return images;
}

async function deleteServiceRequestImage(
  imageId: string,
  authUser: ServiceRequestScopeUser,
  serviceRequestId: string,
) {
  const tenantWhere = getTenantWhere(authUser);
  const task = await prisma.$transaction(async (tx) => {
    const image = await tx.serviceRequestImage.findFirst({
      where: {
        id: imageId,
        serviceRequestId,
        serviceRequest: tenantWhere,
      },
      select: {
        id: true,
        imageUrl: true,
        serviceRequestId: true,
      },
    });

    if (!image) {
      throw new AppError(404, "Imagem não encontrada");
    }

    const objectKey = serviceRequestImageUrlToObjectKey(image.imageUrl);
    const deleted = await tx.serviceRequestImage.deleteMany({
      where: {
        id: image.id,
        serviceRequestId: image.serviceRequestId,
      },
    });

    if (deleted.count !== 1) {
      throw new AppError(409, "A imagem já foi removida por outra operação");
    }

    return createDeleteObjectTask(tx, objectKey);
  });

  try {
    await runMediaStorageWorkerOnce({ taskIds: [task.id] });
  } catch (error) {
    console.error("[MediaStorage] Falha ao iniciar exclusao pos-commit", {
      taskId: task.id,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  return {
    message: "Imagem removida com sucesso",
  };
}

async function removeExecutorFromServiceRequest(
  serviceRequestId: string,
  executorId: string,
  changedBy: {
    id: string;
    role: string;
    municipalityId?: string;
    departmentId?: string;
  },
) {
  if (changedBy.role !== "DEPARTMENT_MANAGER") {
    throw new AppError(403, "Você não tem permissão para remover executores");
  }

  if (!changedBy.municipalityId || !changedBy.departmentId) {
    throw new AppError(
      403,
      "Responsável não está vinculado a um município e uma secretaria",
    );
  }

  const serviceRequest = await prisma.serviceRequest.findUnique({
    where: {
      id: serviceRequestId,
    },
    select: {
      id: true,
      status: true,
      citizenId: true,
      municipalityId: true,
      departmentId: true,
    },
  });

  if (!serviceRequest) {
    throw new AppError(404, "Solicitação de serviço não encontrada");
  }

  if (
    serviceRequest.municipalityId !== changedBy.municipalityId ||
    serviceRequest.departmentId !== changedBy.departmentId
  ) {
    throw new AppError(
      403,
      "Você não tem permissão para alterar solicitação de outra secretaria",
    );
  }

  const removableStatuses: ServiceRequestStatus[] = [
    ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    ServiceRequestStatus.IN_PROGRESS,
  ];

  if (!removableStatuses.includes(serviceRequest.status)) {
    throw new AppError(
      409,
      `Não é possível remover executores quando a solicitação está em ${serviceRequest.status}`,
    );
  }

  await prisma.$transaction(async (tx) => {
    const lockedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequestId,
        status: serviceRequest.status,
        municipalityId: changedBy.municipalityId,
        departmentId: changedBy.departmentId,
      },
      data: {
        status: serviceRequest.status,
      },
    });

    if (lockedRequest.count !== 1) {
      throw new AppError(409, "A solicitação foi alterada por outra operação");
    }

    const executorLink = await tx.serviceRequestExecutor.findFirst({
      where: {
        serviceRequestId,
        executorId,
      },
      include: {
        executor: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!executorLink) {
      throw new AppError(404, "Executor não está atribuído a esta solicitação");
    }

    const assignmentsCount = await tx.serviceRequestExecutor.count({
      where: {
        serviceRequestId,
      },
    });

    if (
      serviceRequest.status === ServiceRequestStatus.IN_PROGRESS &&
      assignmentsCount <= 1
    ) {
      throw new AppError(
        409,
        "Não é possível remover o último executor de uma solicitação em andamento",
      );
    }

    const deletion = await tx.serviceRequestExecutor.deleteMany({
      where: {
        id: executorLink.id,
        serviceRequestId,
        executorId,
      },
    });

    if (deletion.count !== 1) {
      throw new AppError(
        409,
        "A atribuição do executor foi alterada por outra operação",
      );
    }

    const nextStatus =
      serviceRequest.status === ServiceRequestStatus.ASSIGNED_TO_EXECUTOR &&
      assignmentsCount === 1
        ? ServiceRequestStatus.FORWARDED_TO_DEPARTMENT
        : serviceRequest.status;

    if (nextStatus !== serviceRequest.status) {
      await tx.serviceRequest.update({
        where: {
          id: serviceRequestId,
        },
        data: {
          status: nextStatus,
        },
      });
    }

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId,
        oldStatus: serviceRequest.status,
        newStatus: nextStatus,
        changedById: changedBy.id,
        note: `Executor removido pela secretaria: ${executorLink.executor.name}.`,
      },
    });

    if (nextStatus !== serviceRequest.status) {
      await notifyServiceRequestStatusChanged(
        {
          serviceRequestId,
          citizenId: serviceRequest.citizenId,
          municipalityId: serviceRequest.municipalityId,
          oldStatus: serviceRequest.status,
          newStatus: nextStatus,
        },
        tx,
      );
    }
  });

  return {
    message: "Executor removido da solicitação com sucesso",
  };
}

async function listExecutorServiceRequests(
  executorId: string,
  filters: ListServiceRequestsFilters,
) {
  const { page, limit, status, city, district, search } = filters;
  const skip = (page - 1) * limit;

  const where: Prisma.ServiceRequestWhereInput = {
    executors: {
      some: {
        executorId,
      },
    },

    ...(status && { status }),

    ...(city && {
      city: {
        contains: city,
        mode: "insensitive",
      },
    }),

    ...(district && {
      district: {
        contains: district,
        mode: "insensitive",
      },
    }),

    ...(search && {
      OR: [
        { description: { contains: search, mode: "insensitive" } },
        { street: { contains: search, mode: "insensitive" } },
        { district: { contains: search, mode: "insensitive" } },
        { city: { contains: search, mode: "insensitive" } },
      ],
    }),
  };

  const [serviceRequests, total] = await Promise.all([
    prisma.serviceRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        createdAt: "desc",
      },
      include: {
        images: true,
        municipalityRegion: {
          select: {
            id: true,
            name: true,
          },
        },
        citizen: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
          },
        },
        executors: {
          include: {
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
                phone: true,
              },
            },
          },
        },
      },
    }),

    prisma.serviceRequest.count({ where }),
  ]);

  return {
    data: serviceRequests,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function findExecutorCompletionReceipt(serviceRequestId: string, executorId: string, clientCompletionId: string) {
  const completion = await prisma.serviceRequestCompletion.findFirst({
    where: { id: clientCompletionId, serviceRequestId, executorId },
    select: { id: true },
  });

  return completion ? { id: serviceRequestId, completionId: completion.id } : null;
}

async function completeExecutorServiceRequestService({
  serviceRequestId,
  clientCompletionId,
  requestUpdatedAt,
  executorId,
  imageUrls,
  note,
  mediaStorageRollbackTaskIds,
}: CompleteExecutorServiceRequestData) {
  const conflictMessage =
    "A solicitação não está disponível para envio da conclusão";

  if (imageUrls.length > 5) {
    throw new AppError(
      400,
      "É permitido enviar no máximo 5 fotos da conclusão",
    );
  }

  const serviceRequest = await prisma.serviceRequest.findFirst({
    where: {
      id: serviceRequestId,
      executors: {
        some: {
          executorId,
        },
      },
    },
    select: {
      id: true,
      status: true,
      citizenId: true,
      municipalityId: true,
      departmentId: true,
      updatedAt: true,
    },
  });

  if (!serviceRequest) {
    throw new AppError(
      404,
      "Solicitação não encontrada ou não atribuída a este executor",
    );
  }

  if (
    serviceRequest.status !== ServiceRequestStatus.IN_PROGRESS ||
    (requestUpdatedAt && serviceRequest.updatedAt.toISOString() !== requestUpdatedAt)
  ) {
    throw new AppError(409, conflictMessage);
  }

  const normalizedNote = note?.trim() || null;

  const updatedServiceRequest = await prisma.$transaction(async (tx) => {
    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequest.id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: {
          some: {
            executorId,
          },
        },
        updatedAt: serviceRequest.updatedAt,
      },
      data: {
        status: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(409, conflictMessage);
    }

    const pendingCompletion = await tx.serviceRequestCompletion.findFirst({
      where: {
        serviceRequestId: serviceRequest.id,
        status: ServiceRequestCompletionStatus.PENDING,
      },
      select: {
        id: true,
      },
    });

    if (pendingCompletion) {
      throw new AppError(409, conflictMessage);
    }

    const latestCompletion = await tx.serviceRequestCompletion.findFirst({
      where: {
        serviceRequestId: serviceRequest.id,
      },
      orderBy: {
        attemptNumber: "desc",
      },
      select: {
        attemptNumber: true,
      },
    });

    const nextAttemptNumber = (latestCompletion?.attemptNumber ?? 0) + 1;

    await tx.serviceRequestCompletion.create({
      data: {
        ...(clientCompletionId && { id: clientCompletionId }),
        serviceRequestId: serviceRequest.id,
        attemptNumber: nextAttemptNumber,
        executorId,
        submittedById: executorId,
        note: normalizedNote,
        images: {
          create: imageUrls.map((imageUrl) => ({
            imageUrl,
          })),
        },
      },
    });

    await cancelUploadRollbackTasks(
      tx,
      mediaStorageRollbackTaskIds,
      imageUrls,
    );

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      include: {
        completions: {
          orderBy: {
            attemptNumber: "desc",
          },
          include: {
            images: true,
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
            reviewedBy: {
              select: {
                id: true,
                name: true,
                role: true,
              },
            },
          },
        },
        executors: {
          include: {
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: serviceRequest.id,
        oldStatus: ServiceRequestStatus.IN_PROGRESS,
        newStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        note:
          normalizedNote ||
          "Serviço executado e enviado para validação da secretaria",
        changedById: executorId,
      },
    });

    await notifyServiceRequestCompletionSubmitted(
      {
        serviceRequestId: serviceRequest.id,
        municipalityId: serviceRequest.municipalityId,
        departmentId: serviceRequest.departmentId,
      },
      tx,
    );

    await notifyServiceRequestStatusChanged(
      {
        serviceRequestId: serviceRequest.id,
        citizenId: serviceRequest.citizenId,
        municipalityId: serviceRequest.municipalityId,
        oldStatus: serviceRequest.status,
        newStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
      },
      tx,
    );

    return updated;
  });

  const { completions, ...serviceRequestWithoutCompletions } =
    updatedServiceRequest;

  return {
    ...serviceRequestWithoutCompletions,
    completion: completions[0] ?? null,
    completionAttempts: completions,
  };
}

async function validateDepartmentCompletion(
  data: ValidateDepartmentCompletionData,
) {
  const serviceRequest = await prisma.serviceRequest.findFirst({
    where: {
      id: data.serviceRequestId,
      municipalityId: data.municipalityId,
      departmentId: data.departmentId,
    },
    include: {
      completions: {
        where: {
          status: ServiceRequestCompletionStatus.PENDING,
        },
        orderBy: {
          attemptNumber: "desc",
        },
        take: 1,
        include: {
          images: true,
        },
      },
    },
  });

  if (!serviceRequest) {
    throw new AppError(
      404,
      "Solicitação não encontrada ou não pertence à sua secretaria",
    );
  }

  if (
    serviceRequest.status !== ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION
  ) {
    throw new AppError(
      409,
      "A solicitação não está aguardando validação da secretaria",
    );
  }

  const pendingCompletion = serviceRequest.completions[0];

  if (!pendingCompletion) {
    throw new AppError(
      409,
      "A solicitação não possui uma conclusão pendente do executor",
    );
  }

  const validatedAt = new Date();
  const normalizedNote = data.note?.trim();

  return prisma.$transaction(async (tx) => {
    const reviewedCompletion = await tx.serviceRequestCompletion.updateMany({
      where: {
        id: pendingCompletion.id,
        status: ServiceRequestCompletionStatus.PENDING,
      },
      data: {
        status: ServiceRequestCompletionStatus.APPROVED,
        reviewedById: data.departmentManagerId,
        reviewedAt: validatedAt,
        rejectionReason: null,
      },
    });

    if (reviewedCompletion.count !== 1) {
      throw new AppError(409, "Esta conclusão já foi revisada");
    }

    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequest.id,
        status: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        updatedAt: serviceRequest.updatedAt,
        municipalityId: data.municipalityId,
        departmentId: data.departmentId,
      },
      data: {
        status: ServiceRequestStatus.COMPLETED,
        completedValidatedById: data.departmentManagerId,
        completedValidatedAt: validatedAt,
        returnedReason: null,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(
        409,
        "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
      );
    }

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      include: {
        department: {
          select: {
            id: true,
            name: true,
          },
        },
        completedValidatedBy: {
          select: {
            id: true,
            name: true,
            role: true,
          },
        },
        completions: {
          orderBy: {
            attemptNumber: "desc",
          },
          include: {
            images: true,
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
            reviewedBy: {
              select: {
                id: true,
                name: true,
                role: true,
              },
            },
          },
        },
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: serviceRequest.id,
        oldStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        newStatus: ServiceRequestStatus.COMPLETED,
        changedById: data.departmentManagerId,
        note:
          normalizedNote || "Conclusão validada pela secretaria responsável",
      },
    });

    await notifyServiceRequestStatusChanged(
      {
        serviceRequestId: serviceRequest.id,
        citizenId: serviceRequest.citizenId,
        municipalityId: serviceRequest.municipalityId,
        oldStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        newStatus: ServiceRequestStatus.COMPLETED,
      },
      tx,
    );

    const { completions, ...serviceRequestWithoutCompletions } = updated;

    return {
      ...serviceRequestWithoutCompletions,
      completion: completions[0] ?? null,
      completionAttempts: completions,
    };
  });
}

async function rejectDepartmentCompletion(
  data: RejectDepartmentCompletionData,
) {
  const serviceRequest = await prisma.serviceRequest.findFirst({
    where: {
      id: data.serviceRequestId,
      municipalityId: data.municipalityId,
      departmentId: data.departmentId,
    },
    include: {
      completions: {
        where: {
          status: ServiceRequestCompletionStatus.PENDING,
        },
        orderBy: {
          attemptNumber: "desc",
        },
        take: 1,
        include: {
          images: true,
        },
      },
    },
  });

  if (!serviceRequest) {
    throw new AppError(
      404,
      "Solicitação não encontrada ou não pertence à sua secretaria",
    );
  }

  if (
    serviceRequest.status !== ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION
  ) {
    throw new AppError(
      409,
      "A solicitação não está aguardando validação da secretaria",
    );
  }

  const pendingCompletion = serviceRequest.completions[0];

  if (!pendingCompletion) {
    throw new AppError(
      409,
      "A solicitação não possui uma conclusão pendente do executor",
    );
  }

  const reviewedAt = new Date();
  const normalizedReason = data.reason.trim();

  return prisma.$transaction(async (tx) => {
    const reviewedCompletion = await tx.serviceRequestCompletion.updateMany({
      where: {
        id: pendingCompletion.id,
        status: ServiceRequestCompletionStatus.PENDING,
      },
      data: {
        status: ServiceRequestCompletionStatus.REJECTED,
        reviewedById: data.departmentManagerId,
        reviewedAt,
        rejectionReason: normalizedReason,
      },
    });

    if (reviewedCompletion.count !== 1) {
      throw new AppError(409, "Esta conclusão já foi revisada");
    }

    const claimedRequest = await tx.serviceRequest.updateMany({
      where: {
        id: serviceRequest.id,
        status: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        updatedAt: serviceRequest.updatedAt,
        municipalityId: data.municipalityId,
        departmentId: data.departmentId,
      },
      data: {
        status: ServiceRequestStatus.IN_PROGRESS,
        completedValidatedById: null,
        completedValidatedAt: null,
      },
    });

    if (claimedRequest.count !== 1) {
      throw new AppError(
        409,
        "A solicitação foi alterada por outra operação. Atualize os dados e tente novamente.",
      );
    }

    const updated = await tx.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      include: {
        department: {
          select: {
            id: true,
            name: true,
          },
        },
        completions: {
          orderBy: {
            attemptNumber: "desc",
          },
          include: {
            images: true,
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
            reviewedBy: {
              select: {
                id: true,
                name: true,
                role: true,
              },
            },
          },
        },
        executors: {
          include: {
            executor: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        },
      },
    });

    await tx.serviceRequestHistory.create({
      data: {
        serviceRequestId: serviceRequest.id,
        oldStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        newStatus: ServiceRequestStatus.IN_PROGRESS,
        changedById: data.departmentManagerId,
        note: `Conclusão rejeitada pela secretaria. Motivo: ${normalizedReason}`,
      },
    });

    await notifyServiceRequestCompletionRejected(
      {
        serviceRequestId: serviceRequest.id,
        municipalityId: serviceRequest.municipalityId,
      },
      tx,
    );

    await notifyServiceRequestStatusChanged(
      {
        serviceRequestId: serviceRequest.id,
        citizenId: serviceRequest.citizenId,
        municipalityId: serviceRequest.municipalityId,
        oldStatus: serviceRequest.status,
        newStatus: ServiceRequestStatus.IN_PROGRESS,
      },
      tx,
    );

    const { completions, ...serviceRequestWithoutCompletions } = updated;

    return {
      ...serviceRequestWithoutCompletions,
      completion: completions[0] ?? null,
      completionAttempts: completions,
    };
  });
}

export {
  createServiceRequest,
  createServiceRequestWithMetadata,
  listMyServiceRequests,
  assignExecutorsToServiceRequest,
  updateServiceRequestStatus,
  updateServiceRequestPriority,
  findServiceRequestById,
  listServiceRequestsService,
  listServiceRequestHistory,
  listServiceRequestsMap,
  getServiceRequestStats,
  getServiceRequestLocationStats,
  getServiceRequestMonthlyStats,
  listAllServiceRequestImages,
  deleteServiceRequestImage,
  removeExecutorFromServiceRequest,
  listExecutorServiceRequests,
  completeExecutorServiceRequestService,
  findExecutorCompletionReceipt,
  forwardServiceRequestToDepartment,
  validateDepartmentCompletion,
  returnServiceRequestToManager,
  rejectDepartmentCompletion,
};
