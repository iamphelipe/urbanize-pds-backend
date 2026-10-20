import { randomBytes } from "node:crypto";

import {
  MunicipalityStatus,
  Prisma,
  ServiceRequestStatus,
  SupportMessageType,
  SupportMessageVisibility,
  SupportTicketCategory,
  SupportTicketEventType,
  SupportTicketOwnerType,
  SupportTicketScope,
  SupportTicketStatus,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";

import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import type { AuthenticatedUserContext } from "./accessTokenService";

interface CreateSupportTicketData {
  scope: SupportTicketScope;
  category: SupportTicketCategory;
  serviceRequestId?: string;
  message: string;
}

interface ListSupportTicketFilters {
  page: number;
  limit: number;
  status?: SupportTicketStatus;
  scope?: SupportTicketScope;
  category?: SupportTicketCategory;
  search?: string;
  mine?: boolean;
}

interface ListSupportMessageFilters {
  cursor?: string;
  limit: number;
}

interface SendSupportMessageData {
  content: string;
  visibility: SupportMessageVisibility;
  clientMessageId?: string;
}

interface TransferSupportTicketData {
  targetOwnerType: SupportTicketOwnerType;
  departmentId?: string;
  reason: string;
}

const operationalDepartmentStatuses = new Set<ServiceRequestStatus>([
  ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
  ServiceRequestStatus.TEAM_ASSIGNED,
  ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
  ServiceRequestStatus.IN_PROGRESS,
  ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
  ServiceRequestStatus.COMPLETED,
]);

const terminalTicketStatuses = new Set<SupportTicketStatus>([
  SupportTicketStatus.CLOSED,
  SupportTicketStatus.CANCELED,
]);

const supportedActorRoles = new Set<UserRole>([
  UserRole.CITIZEN,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.DEPARTMENT_MANAGER,
]);

const citizenReplyReopenStatuses = new Set<SupportTicketStatus>([
  SupportTicketStatus.WAITING_CITIZEN,
  SupportTicketStatus.RESOLVED,
]);

const platformTicketCategories = new Set<SupportTicketCategory>([
  SupportTicketCategory.ACCOUNT_ACCESS,
  SupportTicketCategory.ACCOUNT_DATA,
  SupportTicketCategory.TECHNICAL_ERROR,
  SupportTicketCategory.OTHER,
]);

const municipalTicketCategories = new Set<SupportTicketCategory>([
  SupportTicketCategory.SERVICE_REQUEST_DELAY,
  SupportTicketCategory.SERVICE_REQUEST_EXECUTION,
  SupportTicketCategory.SERVICE_REQUEST_RESULT,
  SupportTicketCategory.MUNICIPAL_GENERAL,
  SupportTicketCategory.OTHER,
]);

const ticketBaseInclude = {
  municipality: {
    select: {
      id: true,
      name: true,
      state: true,
    },
  },
  department: {
    select: {
      id: true,
      name: true,
      isActive: true,
    },
  },
  serviceRequest: {
    select: {
      id: true,
      status: true,
      categoryName: true,
      description: true,
    },
  },
  citizen: {
    select: {
      id: true,
      name: true,
    },
  },
  assignedTo: {
    select: {
      id: true,
      name: true,
      role: true,
      isActive: true,
      accountStatus: true,
      municipalityId: true,
      departmentId: true,
    },
  },
} satisfies Prisma.SupportTicketInclude;

const messageWithSenderInclude = {
  sender: {
    select: {
      id: true,
      name: true,
      role: true,
    },
  },
} satisfies Prisma.SupportMessageInclude;

export type SupportTicketWithBase = Prisma.SupportTicketGetPayload<{
  include: typeof ticketBaseInclude;
}>;

export type SupportMessageWithSender = Prisma.SupportMessageGetPayload<{
  include: typeof messageWithSenderInclude;
}>;

type TicketWithBase = SupportTicketWithBase;
type MessageWithSender = SupportMessageWithSender;

function ensureSupportedActor(actor: AuthenticatedUserContext) {
  if (!supportedActorRoles.has(actor.role)) {
    throw new AppError(403, "Este perfil não participa do atendimento");
  }
}

function requireMunicipality(actor: AuthenticatedUserContext) {
  if (!actor.municipalityId) {
    throw new AppError(403, "Usuário não está vinculado a nenhum município");
  }

  return actor.municipalityId;
}

function requireDepartment(actor: AuthenticatedUserContext) {
  if (!actor.departmentId) {
    throw new AppError(403, "Usuário não está vinculado a nenhuma Secretaria");
  }

  return actor.departmentId;
}

function accessWhereForActor(
  actor: AuthenticatedUserContext,
): Prisma.SupportTicketWhereInput {
  ensureSupportedActor(actor);

  switch (actor.role) {
    case UserRole.CITIZEN:
      return { citizenId: actor.id };
    case UserRole.ADMIN:
      return { ownerType: SupportTicketOwnerType.ADMIN };
    case UserRole.MANAGER:
      return {
        scope: SupportTicketScope.MUNICIPAL_SERVICE,
        municipalityId: requireMunicipality(actor),
      };
    case UserRole.DEPARTMENT_MANAGER:
      return {
        ownerType: SupportTicketOwnerType.DEPARTMENT,
        municipalityId: requireMunicipality(actor),
        departmentId: requireDepartment(actor),
      };
    default:
      throw new AppError(403, "Este perfil não participa do atendimento");
  }
}

function staffOwnsTicket(
  ticket: Pick<
    TicketWithBase,
    "ownerType" | "municipalityId" | "departmentId"
  >,
  actor: AuthenticatedUserContext,
) {
  if (actor.role === UserRole.ADMIN) {
    return ticket.ownerType === SupportTicketOwnerType.ADMIN;
  }

  if (actor.role === UserRole.MANAGER) {
    return (
      ticket.ownerType === SupportTicketOwnerType.MUNICIPALITY &&
      ticket.municipalityId === actor.municipalityId
    );
  }

  if (actor.role === UserRole.DEPARTMENT_MANAGER) {
    return (
      ticket.ownerType === SupportTicketOwnerType.DEPARTMENT &&
      ticket.municipalityId === actor.municipalityId &&
      ticket.departmentId === actor.departmentId
    );
  }

  return false;
}

function assertStaffOwnsTicket(
  ticket: TicketWithBase,
  actor: AuthenticatedUserContext,
) {
  if (!staffOwnsTicket(ticket, actor)) {
    throw new AppError(
      403,
      "O atendimento não está na fila responsável por este usuário",
    );
  }
}

function assertStaffCanTransfer(
  ticket: TicketWithBase,
  actor: AuthenticatedUserContext,
) {
  if (actor.role === UserRole.MANAGER) {
    if (ticket.municipalityId !== requireMunicipality(actor)) {
      throw new AppError(403, "Atendimento pertence a outro município");
    }

    return;
  }

  assertStaffOwnsTicket(ticket, actor);
}

function generateSupportProtocol(now = new Date()) {
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, "");
  const randomPart = randomBytes(3).toString("hex").toUpperCase();

  return `SUP-${datePart}-${randomPart}`;
}

function isProtocolConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function staffDisplayName(role: UserRole | undefined, ticket: TicketWithBase) {
  if (role === UserRole.ADMIN) {
    return "Equipe Urbanize";
  }

  if (role === UserRole.MANAGER) {
    return "Gestão Municipal";
  }

  if (role === UserRole.DEPARTMENT_MANAGER) {
    return ticket.department?.name ?? "Secretaria responsável";
  }

  if (role === UserRole.CITIZEN) {
    return "Cidadão";
  }

  return "Sistema";
}

function senderLabelForActor(
  actor: AuthenticatedUserContext,
  ticket: TicketWithBase,
) {
  if (actor.role === UserRole.CITIZEN) {
    return "Cidadão";
  }

  return staffDisplayName(actor.role, ticket);
}

export function serializeSupportMessage(
  message: MessageWithSender,
  ticket: TicketWithBase,
  actor: AuthenticatedUserContext,
) {
  const isCitizenView = actor.role === UserRole.CITIZEN;
  const sender = message.sender;

  return {
    id: message.id,
    ticketId: message.ticketId,
    content: message.content,
    visibility: message.visibility,
    type: message.type,
    clientMessageId:
      message.senderId === actor.id ? message.clientMessageId : undefined,
    createdAt: message.createdAt,
    sender: isCitizenView
      ? {
          role: message.senderRole ?? sender?.role ?? null,
          displayName:
            message.type === SupportMessageType.SYSTEM
              ? "Sistema"
              : message.senderId === actor.id
                ? "Você"
                : message.senderLabel ??
                  staffDisplayName(sender?.role, ticket),
        }
      : sender
        ? {
            id: sender.id,
            name: sender.name,
            role: sender.role,
            displayName: sender.name,
          }
        : {
            role: null,
            displayName: "Sistema",
          },
  };
}

export function serializeRealtimeSupportMessage(
  message: MessageWithSender,
  ticket: TicketWithBase,
) {
  return {
    id: message.id,
    ticketId: message.ticketId,
    content: message.content,
    visibility: message.visibility,
    type: message.type,
    createdAt: message.createdAt,
    sender: {
      role: message.senderRole ?? message.sender?.role ?? null,
      displayName:
        message.type === SupportMessageType.SYSTEM
          ? "Sistema"
          : message.senderLabel ??
            staffDisplayName(message.sender?.role, ticket),
    },
  };
}

function serializeTicket(
  ticket: TicketWithBase,
  actor: AuthenticatedUserContext,
  options: {
    unreadCount?: number;
    lastMessage?: MessageWithSender;
  } = {},
) {
  const isCitizenView = actor.role === UserRole.CITIZEN;

  return {
    id: ticket.id,
    protocol: ticket.protocol,
    scope: ticket.scope,
    category: ticket.category,
    status: ticket.status,
    ownerType: ticket.ownerType,
    municipality: ticket.municipality,
    department: ticket.department
      ? {
          id: ticket.department.id,
          name: ticket.department.name,
        }
      : null,
    serviceRequest: ticket.serviceRequest,
    citizen: isCitizenView ? undefined : ticket.citizen,
    assignedTo: isCitizenView ? undefined : ticket.assignedTo,
    responsibleLabel:
      ticket.ownerType === SupportTicketOwnerType.ADMIN
        ? "Equipe Urbanize"
        : ticket.ownerType === SupportTicketOwnerType.MUNICIPALITY
          ? "Gestão Municipal"
          : ticket.department?.name ?? "Secretaria responsável",
    lastMessageAt: ticket.lastMessageAt,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    resolvedAt: ticket.resolvedAt,
    closedAt: ticket.closedAt,
    canceledAt: ticket.canceledAt,
    unreadCount: options.unreadCount,
    lastMessage: options.lastMessage
      ? serializeSupportMessage(options.lastMessage, ticket, actor)
      : undefined,
  };
}

async function resolveInitialRouting(
  citizenId: string,
  data: CreateSupportTicketData,
) {
  const citizen = await prisma.user.findUnique({
    where: { id: citizenId },
    select: {
      id: true,
      role: true,
      municipalityId: true,
      municipality: {
        select: {
          status: true,
        },
      },
    },
  });

  if (!citizen || citizen.role !== UserRole.CITIZEN) {
    throw new AppError(403, "Apenas cidadãos podem abrir atendimentos");
  }

  if (data.scope === SupportTicketScope.PLATFORM) {
    return {
      ownerType: SupportTicketOwnerType.ADMIN,
      municipalityId:
        citizen.municipality?.status === MunicipalityStatus.ACTIVE
          ? citizen.municipalityId
          : null,
      departmentId: null,
      serviceRequestId: null,
      intendedOwnerType: SupportTicketOwnerType.ADMIN,
      fallbackReason: null,
    };
  }

  if (data.serviceRequestId) {
    const serviceRequest = await prisma.serviceRequest.findFirst({
      where: {
        id: data.serviceRequestId,
        citizenId,
      },
      select: {
        id: true,
        municipalityId: true,
        departmentId: true,
        status: true,
        municipality: {
          select: {
            status: true,
          },
        },
        department: {
          select: {
            isActive: true,
          },
        },
      },
    });

    if (!serviceRequest) {
      throw new AppError(
        404,
        "Solicitação não encontrada ou não pertence ao cidadão",
      );
    }

    if (
      !serviceRequest.municipalityId ||
      serviceRequest.municipality?.status !== MunicipalityStatus.ACTIVE
    ) {
      throw new AppError(400, "A solicitação não pertence a um município ativo");
    }

    const routeToDepartment = Boolean(
      serviceRequest.departmentId &&
        serviceRequest.department?.isActive &&
        operationalDepartmentStatuses.has(serviceRequest.status),
    );

    const intendedOwnerType = routeToDepartment
      ? SupportTicketOwnerType.DEPARTMENT
      : SupportTicketOwnerType.MUNICIPALITY;
    const availableRouting = await resolveAvailableMunicipalOwner({
      municipalityId: serviceRequest.municipalityId,
      intendedOwnerType,
      departmentId: routeToDepartment ? serviceRequest.departmentId : null,
    });

    return {
      ...availableRouting,
      municipalityId: serviceRequest.municipalityId,
      serviceRequestId: serviceRequest.id,
      intendedOwnerType,
    };
  }

  if (
    !citizen.municipalityId ||
    citizen.municipality?.status !== MunicipalityStatus.ACTIVE
  ) {
    throw new AppError(
      400,
      "O cidadão não está vinculado a um município ativo",
    );
  }

  const availableRouting = await resolveAvailableMunicipalOwner({
    municipalityId: citizen.municipalityId,
    intendedOwnerType: SupportTicketOwnerType.MUNICIPALITY,
    departmentId: null,
  });

  return {
    ...availableRouting,
    municipalityId: citizen.municipalityId,
    serviceRequestId: null,
    intendedOwnerType: SupportTicketOwnerType.MUNICIPALITY,
  };
}

async function hasActiveSupportUser(
  role: typeof UserRole.MANAGER | typeof UserRole.DEPARTMENT_MANAGER,
  municipalityId: string,
  departmentId?: string | null,
) {
  const user = await prisma.user.findFirst({
    where: {
      role,
      municipalityId,
      isActive: true,
      accountStatus: UserAccountStatus.ACTIVE,
      ...(role === UserRole.DEPARTMENT_MANAGER && { departmentId }),
    },
    select: { id: true },
  });

  return Boolean(user);
}

async function resolveAvailableMunicipalOwner(input: {
  municipalityId: string;
  intendedOwnerType:
    | typeof SupportTicketOwnerType.MUNICIPALITY
    | typeof SupportTicketOwnerType.DEPARTMENT;
  departmentId?: string | null;
}) {
  if (
    input.intendedOwnerType === SupportTicketOwnerType.DEPARTMENT &&
    input.departmentId &&
    (await hasActiveSupportUser(
      UserRole.DEPARTMENT_MANAGER,
      input.municipalityId,
      input.departmentId,
    ))
  ) {
    return {
      ownerType: SupportTicketOwnerType.DEPARTMENT,
      departmentId: input.departmentId,
      fallbackReason: null,
    };
  }

  if (
    await hasActiveSupportUser(
      UserRole.MANAGER,
      input.municipalityId,
    )
  ) {
    return {
      ownerType: SupportTicketOwnerType.MUNICIPALITY,
      departmentId: null,
      fallbackReason:
        input.intendedOwnerType === SupportTicketOwnerType.DEPARTMENT
          ? "DEPARTMENT_WITHOUT_ACTIVE_MANAGER"
          : null,
    };
  }

  return {
    ownerType: SupportTicketOwnerType.ADMIN,
    departmentId: null,
    fallbackReason: "MUNICIPALITY_WITHOUT_ACTIVE_MANAGER",
  };
}

export async function createSupportTicket(
  citizenId: string,
  data: CreateSupportTicketData,
) {
  const routing = await resolveInitialRouting(citizenId, data);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = new Date();
    const protocol = generateSupportProtocol(now);

    try {
      const ticket = await prisma.$transaction(async (tx) => {
        const createdTicket = await tx.supportTicket.create({
          data: {
            protocol,
            scope: data.scope,
            category: data.category,
            ownerType: routing.ownerType,
            citizenId,
            municipalityId: routing.municipalityId,
            departmentId: routing.departmentId,
            serviceRequestId: routing.serviceRequestId,
            lastMessageAt: now,
          },
        });

        await tx.supportMessage.create({
          data: {
            ticketId: createdTicket.id,
            senderId: citizenId,
            senderRole: UserRole.CITIZEN,
            senderLabel: "Cidadão",
            content: data.message,
          },
        });

        await tx.supportTicketReadReceipt.create({
          data: {
            ticketId: createdTicket.id,
            userId: citizenId,
            lastReadAt: now,
          },
        });

        await tx.supportTicketEvent.create({
          data: {
            ticketId: createdTicket.id,
            actorId: citizenId,
            type: SupportTicketEventType.CREATED,
            toStatus: SupportTicketStatus.NEW,
            metadata: {
              ownerType: routing.ownerType,
              departmentId: routing.departmentId,
              intendedOwnerType: routing.intendedOwnerType,
              fallbackReason: routing.fallbackReason,
            },
          },
        });

        return tx.supportTicket.findUniqueOrThrow({
          where: { id: createdTicket.id },
          include: ticketBaseInclude,
        });
      });

      return serializeTicket(ticket, {
        id: citizenId,
        role: UserRole.CITIZEN,
        municipalityId: undefined,
        departmentId: undefined,
      });
    } catch (error) {
      if (isProtocolConflict(error) && attempt < 2) {
        continue;
      }

      throw error;
    }
  }

  throw new AppError(500, "Não foi possível gerar o protocolo do atendimento");
}

export async function listSupportTickets(
  actor: AuthenticatedUserContext,
  filters: ListSupportTicketFilters,
) {
  const skip = (filters.page - 1) * filters.limit;
  const actorWhere = accessWhereForActor(actor);
  const messageVisibilityWhere =
    actor.role === UserRole.CITIZEN
      ? { visibility: SupportMessageVisibility.PUBLIC }
      : {};
  const filterWhere: Prisma.SupportTicketWhereInput = {
    ...(filters.status && { status: filters.status }),
    ...(filters.scope && { scope: filters.scope }),
    ...(filters.category && { category: filters.category }),
    ...(filters.mine && actor.role !== UserRole.CITIZEN
      ? { assignedToId: actor.id }
      : {}),
    ...(filters.search && {
      OR: [
        {
          protocol: {
            contains: filters.search,
            mode: "insensitive" as const,
          },
        },
        {
          messages: {
            some: {
              content: {
                contains: filters.search,
                mode: "insensitive" as const,
              },
              ...messageVisibilityWhere,
            },
          },
        },
      ],
    }),
  };
  const where: Prisma.SupportTicketWhereInput = {
    AND: [actorWhere, filterWhere],
  };

  const [tickets, total] = await Promise.all([
    prisma.supportTicket.findMany({
      where,
      skip,
      take: filters.limit,
      orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
      include: {
        ...ticketBaseInclude,
        messages: {
          where: messageVisibilityWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          include: messageWithSenderInclude,
        },
        readReceipts: {
          where: { userId: actor.id },
          take: 1,
        },
      },
    }),
    prisma.supportTicket.count({ where }),
  ]);

  const data = await Promise.all(
    tickets.map(async (ticket) => {
      const lastReadAt = ticket.readReceipts[0]?.lastReadAt;
      const unreadCount = await prisma.supportMessage.count({
        where: {
          ticketId: ticket.id,
          OR: [{ senderId: null }, { senderId: { not: actor.id } }],
          ...messageVisibilityWhere,
          ...(lastReadAt && { createdAt: { gt: lastReadAt } }),
        },
      });

      return serializeTicket(ticket, actor, {
        unreadCount,
        lastMessage: ticket.messages[0],
      });
    }),
  );

  return {
    data,
    meta: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

async function findAccessibleTicket(
  ticketId: string,
  actor: AuthenticatedUserContext,
) {
  const ticket = await prisma.supportTicket.findFirst({
    where: {
      id: ticketId,
      AND: [accessWhereForActor(actor)],
    },
    include: ticketBaseInclude,
  });

  if (!ticket) {
    throw new AppError(404, "Atendimento não encontrado");
  }

  return ticket;
}

export async function getSupportTicketById(
  ticketId: string,
  actor: AuthenticatedUserContext,
) {
  const ticket = await findAccessibleTicket(ticketId, actor);
  const staffView = actor.role !== UserRole.CITIZEN;

  const audit = staffView
    ? await Promise.all([
        prisma.supportTicketTransfer.findMany({
          where: { ticketId },
          orderBy: { createdAt: "asc" },
          include: {
            transferredBy: {
              select: { id: true, name: true, role: true },
            },
          },
        }),
        prisma.supportTicketEvent.findMany({
          where: { ticketId },
          orderBy: { createdAt: "asc" },
          include: {
            actor: {
              select: { id: true, name: true, role: true },
            },
          },
        }),
      ])
    : [[], []];

  return {
    ...serializeTicket(ticket, actor),
    transfers: staffView ? audit[0] : undefined,
    events: staffView ? audit[1] : undefined,
  };
}

export async function listSupportMessages(
  ticketId: string,
  actor: AuthenticatedUserContext,
  filters: ListSupportMessageFilters,
) {
  const ticket = await findAccessibleTicket(ticketId, actor);
  const visibilityWhere =
    actor.role === UserRole.CITIZEN
      ? { visibility: SupportMessageVisibility.PUBLIC }
      : {};

  if (filters.cursor) {
    const cursorExists = await prisma.supportMessage.findFirst({
      where: {
        id: filters.cursor,
        ticketId,
        ...visibilityWhere,
      },
      select: { id: true },
    });

    if (!cursorExists) {
      throw new AppError(400, "Cursor inválido para este atendimento");
    }
  }

  const messages = await prisma.supportMessage.findMany({
    where: {
      ticketId,
      ...visibilityWhere,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: filters.limit + 1,
    ...(filters.cursor && {
      cursor: { id: filters.cursor },
      skip: 1,
    }),
    include: messageWithSenderInclude,
  });

  const hasMore = messages.length > filters.limit;
  const page = hasMore ? messages.slice(0, filters.limit) : messages;
  const nextCursor = hasMore ? page[page.length - 1]?.id : undefined;

  return {
    data: page
      .reverse()
      .map((message) => serializeSupportMessage(message, ticket, actor)),
    meta: {
      nextCursor,
      hasMore,
    },
  };
}

export async function sendSupportMessage(
  ticketId: string,
  actor: AuthenticatedUserContext,
  data: SendSupportMessageData,
) {
  const ticket = await findAccessibleTicket(ticketId, actor);

  if (terminalTicketStatuses.has(ticket.status)) {
    throw new AppError(409, "Este atendimento já foi encerrado");
  }

  if (actor.role === UserRole.CITIZEN) {
    if (data.visibility !== SupportMessageVisibility.PUBLIC) {
      throw new AppError(403, "Cidadãos não podem enviar notas internas");
    }
  } else {
    assertStaffOwnsTicket(ticket, actor);

    if (ticket.assignedToId !== actor.id) {
      throw new AppError(409, "Assuma o atendimento antes de responder");
    }
  }

  if (data.clientMessageId) {
    const existingMessage = await prisma.supportMessage.findUnique({
      where: {
        senderId_clientMessageId: {
          senderId: actor.id,
          clientMessageId: data.clientMessageId,
        },
      },
      include: messageWithSenderInclude,
    });

    if (existingMessage) {
      if (existingMessage.ticketId !== ticketId) {
        throw new AppError(409, "Identificador de mensagem já utilizado");
      }

      return {
        message: existingMessage,
        ticket,
        duplicate: true,
      };
    }
  }

  const now = new Date();
  const shouldReturnToProgress =
    actor.role === UserRole.CITIZEN &&
    citizenReplyReopenStatuses.has(ticket.status);

  try {
    const result = await prisma.$transaction(async (tx) => {
      const ticketUpdate = await tx.supportTicket.updateMany({
        where: {
          id: ticketId,
          status: ticket.status,
          ...(actor.role === UserRole.CITIZEN
            ? { citizenId: actor.id }
            : {
                ownerType: ticket.ownerType,
                municipalityId: ticket.municipalityId,
                departmentId: ticket.departmentId,
                assignedToId: actor.id,
              }),
        },
        data: {
          lastMessageAt: now,
          ...(shouldReturnToProgress && {
            status: SupportTicketStatus.IN_PROGRESS,
            resolvedAt: null,
          }),
        },
      });

      if (ticketUpdate.count !== 1) {
        throw new AppError(
          409,
          "O atendimento foi alterado por outra operação. Atualize a tela.",
        );
      }

      const message = await tx.supportMessage.create({
        data: {
          ticketId,
          senderId: actor.id,
          senderRole: actor.role,
          senderLabel: senderLabelForActor(actor, ticket),
          content: data.content,
          visibility: data.visibility,
          clientMessageId: data.clientMessageId,
        },
        include: messageWithSenderInclude,
      });

      await tx.supportTicketReadReceipt.upsert({
        where: {
          ticketId_userId: {
            ticketId,
            userId: actor.id,
          },
        },
        create: {
          ticketId,
          userId: actor.id,
          lastReadAt: now,
        },
        update: {
          lastReadAt: now,
        },
      });

      if (shouldReturnToProgress) {
        await tx.supportTicketEvent.create({
          data: {
            ticketId,
            actorId: actor.id,
            type: SupportTicketEventType.STATUS_CHANGED,
            fromStatus: ticket.status,
            toStatus: SupportTicketStatus.IN_PROGRESS,
          },
        });
      }

      return message;
    });

    return {
      message: result,
      ticket: {
        ...ticket,
        status: shouldReturnToProgress
          ? SupportTicketStatus.IN_PROGRESS
          : ticket.status,
        lastMessageAt: now,
        resolvedAt: shouldReturnToProgress ? null : ticket.resolvedAt,
      },
      duplicate: false,
    };
  } catch (error) {
    if (isProtocolConflict(error) && data.clientMessageId) {
      const existingMessage = await prisma.supportMessage.findUnique({
        where: {
          senderId_clientMessageId: {
            senderId: actor.id,
            clientMessageId: data.clientMessageId,
          },
        },
        include: messageWithSenderInclude,
      });

      if (existingMessage?.ticketId === ticketId) {
        return {
          message: existingMessage,
          ticket,
          duplicate: true,
        };
      }
    }

    throw error;
  }
}

export async function claimSupportTicket(
  ticketId: string,
  actor: AuthenticatedUserContext,
) {
  if (actor.role === UserRole.CITIZEN) {
    throw new AppError(403, "Cidadãos não podem assumir atendimentos");
  }

  const ticket = await findAccessibleTicket(ticketId, actor);
  assertStaffOwnsTicket(ticket, actor);

  if (terminalTicketStatuses.has(ticket.status)) {
    throw new AppError(409, "Este atendimento já foi encerrado");
  }

  const assignedUserIsEligible = Boolean(
    ticket.assignedTo?.isActive &&
      ticket.assignedTo.accountStatus === UserAccountStatus.ACTIVE &&
      ((ticket.ownerType === SupportTicketOwnerType.ADMIN &&
        ticket.assignedTo.role === UserRole.ADMIN) ||
        (ticket.ownerType === SupportTicketOwnerType.MUNICIPALITY &&
          ticket.assignedTo.role === UserRole.MANAGER &&
          ticket.assignedTo.municipalityId === ticket.municipalityId) ||
        (ticket.ownerType === SupportTicketOwnerType.DEPARTMENT &&
          ticket.assignedTo.role === UserRole.DEPARTMENT_MANAGER &&
          ticket.assignedTo.municipalityId === ticket.municipalityId &&
          ticket.assignedTo.departmentId === ticket.departmentId)),
  );

  if (
    ticket.assignedToId &&
    ticket.assignedToId !== actor.id &&
    assignedUserIsEligible
  ) {
    throw new AppError(
      409,
      "Este atendimento já foi assumido por outra pessoa",
    );
  }

  if (ticket.assignedToId === actor.id) {
    return getSupportTicketById(ticketId, actor);
  }

  const nextStatus =
    ticket.status === SupportTicketStatus.NEW
      ? SupportTicketStatus.IN_PROGRESS
      : ticket.status;

  await prisma.$transaction(async (tx) => {
    const claim = await tx.supportTicket.updateMany({
      where: {
        id: ticketId,
        assignedToId: ticket.assignedToId,
        status: ticket.status,
        ownerType: ticket.ownerType,
        municipalityId: ticket.municipalityId,
        departmentId: ticket.departmentId,
      },
      data: {
        assignedToId: actor.id,
        status: nextStatus,
      },
    });

    if (claim.count !== 1) {
      throw new AppError(409, "O atendimento foi assumido por outra pessoa");
    }

    await tx.supportTicketEvent.create({
      data: {
        ticketId,
        actorId: actor.id,
        type: SupportTicketEventType.CLAIMED,
        fromStatus: ticket.status,
        toStatus: nextStatus,
        metadata: {
          previousAssigneeId: ticket.assignedToId,
        },
      },
    });
  });

  return getSupportTicketById(ticketId, actor);
}

function ensureAllowedStatusTransition(
  ticket: TicketWithBase,
  actor: AuthenticatedUserContext,
  targetStatus: SupportTicketStatus,
) {
  if (actor.role === UserRole.CITIZEN) {
    const allowed =
      targetStatus === SupportTicketStatus.CANCELED
        ? !terminalTicketStatuses.has(ticket.status) &&
          ticket.status !== SupportTicketStatus.RESOLVED
        : targetStatus === SupportTicketStatus.IN_PROGRESS &&
          ticket.status === SupportTicketStatus.RESOLVED;

    if (!allowed) {
      throw new AppError(400, "Transição de status não permitida ao cidadão");
    }

    return;
  }

  assertStaffOwnsTicket(ticket, actor);

  if (ticket.assignedToId !== actor.id) {
    throw new AppError(409, "Assuma o atendimento antes de alterar o status");
  }

  const allowedByCurrentStatus: Record<
    SupportTicketStatus,
    SupportTicketStatus[]
  > = {
    NEW: [SupportTicketStatus.IN_PROGRESS],
    IN_PROGRESS: [
      SupportTicketStatus.WAITING_CITIZEN,
      SupportTicketStatus.RESOLVED,
    ],
    WAITING_CITIZEN: [
      SupportTicketStatus.IN_PROGRESS,
      SupportTicketStatus.RESOLVED,
    ],
    RESOLVED: [
      SupportTicketStatus.IN_PROGRESS,
      SupportTicketStatus.CLOSED,
    ],
    CLOSED: [],
    CANCELED: [],
  };

  if (!allowedByCurrentStatus[ticket.status].includes(targetStatus)) {
    throw new AppError(400, "Transição de status não permitida");
  }
}

export async function updateSupportTicketStatus(
  ticketId: string,
  actor: AuthenticatedUserContext,
  targetStatus: SupportTicketStatus,
) {
  const ticket = await findAccessibleTicket(ticketId, actor);
  ensureAllowedStatusTransition(ticket, actor, targetStatus);
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const statusUpdate = await tx.supportTicket.updateMany({
      where: {
        id: ticketId,
        status: ticket.status,
        ownerType: ticket.ownerType,
        municipalityId: ticket.municipalityId,
        departmentId: ticket.departmentId,
        ...(actor.role === UserRole.CITIZEN
          ? { citizenId: actor.id }
          : { assignedToId: actor.id }),
      },
      data: {
        status: targetStatus,
        resolvedAt:
          targetStatus === SupportTicketStatus.RESOLVED
            ? now
            : targetStatus === SupportTicketStatus.IN_PROGRESS
              ? null
              : ticket.resolvedAt,
        closedAt:
          targetStatus === SupportTicketStatus.CLOSED ? now : ticket.closedAt,
        canceledAt:
          targetStatus === SupportTicketStatus.CANCELED
            ? now
            : ticket.canceledAt,
      },
    });

    if (statusUpdate.count !== 1) {
      throw new AppError(
        409,
        "O atendimento foi alterado por outra operação. Atualize a tela.",
      );
    }

    await tx.supportTicketEvent.create({
      data: {
        ticketId,
        actorId: actor.id,
        type: SupportTicketEventType.STATUS_CHANGED,
        fromStatus: ticket.status,
        toStatus: targetStatus,
      },
    });
  });

  return getSupportTicketById(ticketId, actor);
}

function validateTransferTarget(
  ticket: TicketWithBase,
  actor: AuthenticatedUserContext,
  data: TransferSupportTicketData,
) {
  if (data.targetOwnerType === ticket.ownerType) {
    const sameDepartment =
      data.targetOwnerType !== SupportTicketOwnerType.DEPARTMENT ||
      data.departmentId === ticket.departmentId;

    if (sameDepartment) {
      throw new AppError(400, "O atendimento já está nesta fila");
    }
  }

  if (
    actor.role === UserRole.ADMIN &&
    data.targetOwnerType !== SupportTicketOwnerType.MUNICIPALITY
  ) {
    throw new AppError(
      403,
      "A Equipe Urbanize deve encaminhar atendimentos municipais ao Gestor",
    );
  }

  if (
    actor.role === UserRole.DEPARTMENT_MANAGER &&
    data.targetOwnerType === SupportTicketOwnerType.DEPARTMENT
  ) {
    throw new AppError(
      403,
      "Encaminhamentos entre Secretarias devem passar pelo Gestor",
    );
  }

  if (
    actor.role === UserRole.MANAGER &&
    data.targetOwnerType === SupportTicketOwnerType.MUNICIPALITY &&
    ticket.ownerType === SupportTicketOwnerType.MUNICIPALITY
  ) {
    throw new AppError(400, "O atendimento já pertence à Gestão Municipal");
  }
}

export async function transferSupportTicket(
  ticketId: string,
  actor: AuthenticatedUserContext,
  data: TransferSupportTicketData,
) {
  if (actor.role === UserRole.CITIZEN) {
    throw new AppError(403, "Cidadãos não podem encaminhar atendimentos");
  }

  const ticket = await findAccessibleTicket(ticketId, actor);
  assertStaffCanTransfer(ticket, actor);

  if (terminalTicketStatuses.has(ticket.status)) {
    throw new AppError(409, "Este atendimento já foi encerrado");
  }

  validateTransferTarget(ticket, actor, data);

  if (!ticket.municipalityId) {
    throw new AppError(
      400,
      "O cidadão não possui município ativo para receber o atendimento",
    );
  }

  const municipality = await prisma.municipality.findFirst({
    where: {
      id: ticket.municipalityId,
      status: MunicipalityStatus.ACTIVE,
    },
    select: { id: true },
  });

  if (!municipality) {
    throw new AppError(400, "Município de destino não encontrado ou inativo");
  }

  let targetDepartment: { id: string; name: string } | null = null;

  if (data.targetOwnerType === SupportTicketOwnerType.DEPARTMENT) {
    targetDepartment = await prisma.department.findFirst({
      where: {
        id: data.departmentId,
        municipalityId: ticket.municipalityId,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
      },
    });

    if (!targetDepartment) {
      throw new AppError(
        404,
        "Secretaria de destino não encontrada ou não pertence ao município",
      );
    }

    const hasDepartmentManager = await hasActiveSupportUser(
      UserRole.DEPARTMENT_MANAGER,
      ticket.municipalityId,
      targetDepartment.id,
    );

    if (!hasDepartmentManager) {
      throw new AppError(
        409,
        "A Secretaria de destino não possui Responsável ativo",
      );
    }
  }

  if (data.targetOwnerType === SupportTicketOwnerType.MUNICIPALITY) {
    const hasManager = await hasActiveSupportUser(
      UserRole.MANAGER,
      ticket.municipalityId,
    );

    if (!hasManager) {
      throw new AppError(409, "O município não possui Gestor ativo");
    }
  }

  const targetDepartmentId = targetDepartment?.id ?? null;
  const targetScope =
    data.targetOwnerType === SupportTicketOwnerType.ADMIN
      ? SupportTicketScope.PLATFORM
      : SupportTicketScope.MUNICIPAL_SERVICE;
  const targetCategory =
    targetScope === SupportTicketScope.PLATFORM
      ? platformTicketCategories.has(ticket.category)
        ? ticket.category
        : SupportTicketCategory.TECHNICAL_ERROR
      : municipalTicketCategories.has(ticket.category)
        ? ticket.category
        : SupportTicketCategory.MUNICIPAL_GENERAL;
  const targetLabel =
    data.targetOwnerType === SupportTicketOwnerType.ADMIN
      ? "Equipe Urbanize"
      : data.targetOwnerType === SupportTicketOwnerType.MUNICIPALITY
        ? "Gestão Municipal"
        : targetDepartment?.name ?? "Secretaria responsável";
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const transferUpdate = await tx.supportTicket.updateMany({
      where: {
        id: ticketId,
        status: ticket.status,
        ownerType: ticket.ownerType,
        municipalityId: ticket.municipalityId,
        departmentId: ticket.departmentId,
      },
      data: {
        ownerType: data.targetOwnerType,
        scope: targetScope,
        category: targetCategory,
        departmentId: targetDepartmentId,
        assignedToId: null,
        status: SupportTicketStatus.NEW,
        resolvedAt: null,
        closedAt: null,
        lastMessageAt: now,
      },
    });

    if (transferUpdate.count !== 1) {
      throw new AppError(
        409,
        "O atendimento foi alterado por outra operação. Atualize a tela.",
      );
    }

    await tx.supportTicketTransfer.create({
      data: {
        ticketId,
        fromOwnerType: ticket.ownerType,
        fromDepartmentId: ticket.departmentId,
        toOwnerType: data.targetOwnerType,
        toDepartmentId: targetDepartmentId,
        reason: data.reason,
        transferredById: actor.id,
      },
    });

    await tx.supportTicketEvent.create({
      data: {
        ticketId,
        actorId: actor.id,
        type: SupportTicketEventType.TRANSFERRED,
        fromStatus: ticket.status,
        toStatus: SupportTicketStatus.NEW,
        metadata: {
          fromOwnerType: ticket.ownerType,
          fromDepartmentId: ticket.departmentId,
          fromCategory: ticket.category,
          toOwnerType: data.targetOwnerType,
          toDepartmentId: targetDepartmentId,
          toCategory: targetCategory,
        },
      },
    });

    await tx.supportMessage.create({
      data: {
        ticketId,
        content: `Atendimento encaminhado para ${targetLabel}.`,
        type: SupportMessageType.SYSTEM,
        visibility: SupportMessageVisibility.PUBLIC,
      },
    });
  });

  const transferredTicket = await prisma.supportTicket.findUniqueOrThrow({
    where: { id: ticketId },
    include: ticketBaseInclude,
  });

  return serializeTicket(transferredTicket, actor);
}

export async function markSupportTicketRead(
  ticketId: string,
  actor: AuthenticatedUserContext,
) {
  await findAccessibleTicket(ticketId, actor);
  const now = new Date();

  await prisma.supportTicketReadReceipt.upsert({
    where: {
      ticketId_userId: {
        ticketId,
        userId: actor.id,
      },
    },
    create: {
      ticketId,
      userId: actor.id,
      lastReadAt: now,
    },
    update: {
      lastReadAt: now,
    },
  });

  return { ticketId, lastReadAt: now };
}

export async function getAccessibleSupportTicket(
  ticketId: string,
  actor: AuthenticatedUserContext,
) {
  return findAccessibleTicket(ticketId, actor);
}

export async function getSupportMessageForActor(
  messageId: string,
  actor: AuthenticatedUserContext,
) {
  const message = await prisma.supportMessage.findUnique({
    where: { id: messageId },
    include: messageWithSenderInclude,
  });

  if (!message) {
    throw new AppError(404, "Mensagem não encontrada");
  }

  const ticket = await findAccessibleTicket(message.ticketId, actor);

  if (
    actor.role === UserRole.CITIZEN &&
    message.visibility === SupportMessageVisibility.INTERNAL
  ) {
    throw new AppError(404, "Mensagem não encontrada");
  }

  return serializeSupportMessage(message, ticket, actor);
}
