import {
  NotificationType,
  Prisma,
  ServiceRequestPriority,
  ServiceRequestStatus,
} from "@prisma/client";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import { prepareDemandEmailDelivery } from "./notificationEmailService";
import {
  getServiceRequestPriorityLabel,
  getServiceRequestStatusLabel,
} from "./notificationText";

type NotificationClient = Prisma.TransactionClient | typeof prisma;
type NotificationData = Prisma.InputJsonValue;

interface CreateNotificationData {
  userId: string;
  municipalityId?: string | null;
  type: NotificationType;
  title: string;
  message: string;
  data?: NotificationData;
}

interface CreateNotificationsForUsersData {
  userIds: string[];
  municipalityId?: string | null;
  type: NotificationType;
  title: string;
  message: string;
  data?: NotificationData;
}

interface ListNotificationsFilters {
  page: number;
  limit: number;
  unreadOnly: boolean;
}

const notificationSelect = {
  id: true,
  userId: true,
  municipalityId: true,
  type: true,
  title: true,
  message: true,
  data: true,
  readAt: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect;

type ActivePushToken = {
  id: string;
  userId: string;
};

function uniqueIds(ids: string[]) {
  return [...new Set(ids)];
}

async function createNotification(
  data: CreateNotificationData,
  client: NotificationClient = prisma,
) {
  const recipient = await client.user.findFirst({
    where: {
      id: data.userId,
      isActive: true,
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      municipalityId: true,
      departmentId: true,
    },
  });

  if (!recipient) {
    return null;
  }

  if (
    data.municipalityId != null &&
    recipient.role !== "CITIZEN" &&
    recipient.municipalityId !== data.municipalityId
  ) {
    return null;
  }

  const pushTokens = await client.pushToken.findMany({
    where: {
      userId: recipient.id,
      isActive: true,
    },
    select: {
      id: true,
      userId: true,
    },
  });

  const emailDelivery = await prepareDemandEmailDelivery(data, recipient, client);

  return client.notification.create({
    data: {
      userId: recipient.id,
      municipalityId: data.municipalityId ?? null,
      type: data.type,
      title: data.title,
      message: data.message,
      data: data.data ?? Prisma.JsonNull,
      ...(emailDelivery ? { emailDelivery: { create: emailDelivery } } : {}),
      ...(pushTokens.length > 0
        ? {
            pushDeliveries: {
              create: pushTokens.map((pushToken) => ({
                pushTokenId: pushToken.id,
                userId: recipient.id,
              })),
            },
          }
        : {}),
    },
    select: notificationSelect,
  });
}

async function createNotificationsForUsersWithClient(
  data: CreateNotificationsForUsersData,
  client: NotificationClient,
) {
  const userIds = uniqueIds(data.userIds);

  if (userIds.length === 0) {
    return 0;
  }

  const recipients = await client.user.findMany({
    where: {
      id: {
        in: userIds,
      },
      isActive: true,
      ...(data.municipalityId != null
        ? {
            municipalityId: data.municipalityId,
          }
        : {}),
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      municipalityId: true,
      departmentId: true,
    },
  });

  if (recipients.length === 0) {
    return 0;
  }

  const pushTokens = await client.pushToken.findMany({
    where: {
      userId: {
        in: recipients.map((recipient) => recipient.id),
      },
      isActive: true,
    },
    select: {
      id: true,
      userId: true,
    },
  });
  const pushTokensByUser = new Map<string, ActivePushToken[]>();

  for (const pushToken of pushTokens) {
    const userPushTokens = pushTokensByUser.get(pushToken.userId) ?? [];
    userPushTokens.push(pushToken);
    pushTokensByUser.set(pushToken.userId, userPushTokens);
  }

  for (const recipient of recipients) {
    const recipientPushTokens = pushTokensByUser.get(recipient.id) ?? [];
    const emailDelivery = await prepareDemandEmailDelivery(data, recipient, client);

    await client.notification.create({
      data: {
        userId: recipient.id,
        municipalityId: data.municipalityId ?? null,
        type: data.type,
        title: data.title,
        message: data.message,
        data: data.data ?? Prisma.JsonNull,
        ...(emailDelivery ? { emailDelivery: { create: emailDelivery } } : {}),
        ...(recipientPushTokens.length > 0
          ? {
              pushDeliveries: {
                create: recipientPushTokens.map((pushToken) => ({
                  pushTokenId: pushToken.id,
                  userId: recipient.id,
                })),
              },
            }
          : {}),
      },
      select: {
        id: true,
      },
    });
  }

  return recipients.length;
}

async function createNotificationsForUsers(
  data: CreateNotificationsForUsersData,
  client: NotificationClient = prisma,
) {
  if (client === prisma) {
    return prisma.$transaction((transaction) =>
      createNotificationsForUsersWithClient(data, transaction),
    );
  }

  return createNotificationsForUsersWithClient(data, client);
}

async function listMyNotifications(
  userId: string,
  filters: ListNotificationsFilters,
) {
  const skip = (filters.page - 1) * filters.limit;
  const where: Prisma.NotificationWhereInput = {
    userId,
    ...(filters.unreadOnly
      ? {
          readAt: null,
        }
      : {}),
  };

  const [notifications, total] = await Promise.all([
    prisma.notification.findMany({
      where,
      skip,
      take: filters.limit,
      orderBy: {
        createdAt: "desc",
      },
      select: notificationSelect,
    }),
    prisma.notification.count({ where }),
  ]);

  return {
    data: notifications,
    meta: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.ceil(total / filters.limit),
    },
  };
}

async function getUnreadNotificationsCount(userId: string) {
  const count = await prisma.notification.count({
    where: {
      userId,
      readAt: null,
    },
  });

  return { count };
}

async function markNotificationAsRead(id: string, userId: string) {
  const updated = await prisma.notification.updateMany({
    where: {
      id,
      userId,
      readAt: null,
    },
    data: {
      readAt: new Date(),
    },
  });

  if (updated.count === 0) {
    const existing = await prisma.notification.findFirst({
      where: {
        id,
        userId,
      },
      select: notificationSelect,
    });

    if (!existing) {
      throw new AppError(404, "Notificação não encontrada");
    }

    return existing;
  }

  return prisma.notification.findFirstOrThrow({
    where: {
      id,
      userId,
    },
    select: notificationSelect,
  });
}

async function markAllNotificationsAsRead(userId: string) {
  const result = await prisma.notification.updateMany({
    where: {
      userId,
      readAt: null,
    },
    data: {
      readAt: new Date(),
    },
  });

  return {
    count: result.count,
  };
}

async function getDepartmentManagerRecipientIds(
  data: {
    municipalityId: string | null;
    departmentId: string | null;
  },
  client: NotificationClient,
) {
  if (!data.municipalityId || !data.departmentId) {
    return [];
  }

  const managers = await client.user.findMany({
    where: {
      role: "DEPARTMENT_MANAGER",
      isActive: true,
      municipalityId: data.municipalityId,
      departmentId: data.departmentId,
    },
    select: {
      id: true,
    },
  });

  return managers.map((manager) => manager.id);
}

async function getAssignedExecutorRecipientIds(
  serviceRequestId: string,
  client: NotificationClient,
) {
  const assignments = await client.serviceRequestExecutor.findMany({
    where: {
      serviceRequestId,
      executor: {
        isActive: true,
      },
    },
    select: {
      executorId: true,
    },
  });

  return assignments.map((assignment) => assignment.executorId);
}

function serviceRequestData(
  serviceRequestId: string,
  extra?: Record<string, string>,
): NotificationData {
  return {
    serviceRequestId,
    ...extra,
  };
}

async function notifyServiceRequestCreated(
  data: {
    serviceRequestId: string;
    citizenId: string | null;
    municipalityId: string | null;
  },
  client: NotificationClient,
) {
  if (!data.citizenId) {
    return;
  }

  await createNotification(
    {
      userId: data.citizenId,
      municipalityId: data.municipalityId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: serviceRequestData(data.serviceRequestId),
    },
    client,
  );
}

async function notifyServiceRequestRouted(
  data: {
    serviceRequestId: string;
    municipalityId: string | null;
    departmentId: string | null;
  },
  client: NotificationClient,
) {
  const recipientIds = await getDepartmentManagerRecipientIds(data, client);

  await createNotificationsForUsers(
    {
      userIds: recipientIds,
      municipalityId: data.municipalityId,
      type: NotificationType.SERVICE_REQUEST_ROUTED,
      title: "Solicitação encaminhada",
      message: "Uma solicitação foi encaminhada para sua secretaria.",
      data: serviceRequestData(data.serviceRequestId),
    },
    client,
  );
}

async function notifyExecutorsAssigned(
  data: {
    serviceRequestId: string;
    municipalityId: string | null;
    executorIds: string[];
  },
  client: NotificationClient,
) {
  await createNotificationsForUsers(
    {
      userIds: data.executorIds,
      municipalityId: data.municipalityId,
      type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
      title: "Nova solicitação atribuída",
      message: "Uma solicitação foi atribuída a você.",
      data: serviceRequestData(data.serviceRequestId),
    },
    client,
  );
}

async function notifyServiceRequestStatusChanged(
  data: {
    serviceRequestId: string;
    citizenId: string | null;
    municipalityId: string | null;
    oldStatus: ServiceRequestStatus;
    newStatus: ServiceRequestStatus;
    executorIds?: string[];
  },
  client: NotificationClient,
) {
  if (data.oldStatus === data.newStatus) {
    return;
  }

  if (data.citizenId) {
    await createNotification(
      {
        userId: data.citizenId,
        municipalityId: data.municipalityId,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        title: "Solicitação atualizada",
        message: `O status da sua solicitação foi atualizado para ${getServiceRequestStatusLabel(
          data.newStatus,
        )}.`,
        data: serviceRequestData(data.serviceRequestId, {
          oldStatus: data.oldStatus,
          newStatus: data.newStatus,
        }),
      },
      client,
    );
  }

  if (data.newStatus === ServiceRequestStatus.CANCELED) {
    await createNotificationsForUsers(
      {
        userIds: data.executorIds ?? [],
        municipalityId: data.municipalityId,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        title: "Solicitação cancelada",
        message: "Uma solicitação atribuída a você foi cancelada.",
        data: serviceRequestData(data.serviceRequestId, {
          oldStatus: data.oldStatus,
          newStatus: data.newStatus,
        }),
      },
      client,
    );
  }
}

async function notifyServiceRequestPriorityChanged(
  data: {
    serviceRequestId: string;
    municipalityId: string | null;
    oldPriority: ServiceRequestPriority;
    newPriority: ServiceRequestPriority;
  },
  client: NotificationClient,
) {
  if (data.oldPriority === data.newPriority) {
    return;
  }

  const executorIds = await getAssignedExecutorRecipientIds(
    data.serviceRequestId,
    client,
  );

  await createNotificationsForUsers(
    {
      userIds: executorIds,
      municipalityId: data.municipalityId,
      type: NotificationType.SERVICE_REQUEST_PRIORITY_CHANGED,
      title: "Prioridade alterada",
      message: `A prioridade de uma solicitação atribuída a você foi alterada para ${getServiceRequestPriorityLabel(
        data.newPriority,
      )}.`,
      data: serviceRequestData(data.serviceRequestId, {
        oldPriority: data.oldPriority,
        newPriority: data.newPriority,
      }),
    },
    client,
  );
}

async function notifyServiceRequestCompletionSubmitted(
  data: {
    serviceRequestId: string;
    municipalityId: string | null;
    departmentId: string | null;
  },
  client: NotificationClient,
) {
  const recipientIds = await getDepartmentManagerRecipientIds(data, client);

  await createNotificationsForUsers(
    {
      userIds: recipientIds,
      municipalityId: data.municipalityId,
      type: NotificationType.SERVICE_REQUEST_COMPLETION_SUBMITTED,
      title: "Conclusão enviada",
      message: "Uma solicitação aguarda validação da secretaria.",
      data: serviceRequestData(data.serviceRequestId),
    },
    client,
  );
}

async function notifyServiceRequestCompletionRejected(
  data: {
    serviceRequestId: string;
    municipalityId: string | null;
  },
  client: NotificationClient,
) {
  const executorIds = await getAssignedExecutorRecipientIds(
    data.serviceRequestId,
    client,
  );

  await createNotificationsForUsers(
    {
      userIds: executorIds,
      municipalityId: data.municipalityId,
      type: NotificationType.SERVICE_REQUEST_COMPLETION_REJECTED,
      title: "Conclusão rejeitada",
      message: "A conclusão de uma solicitação foi rejeitada pela secretaria.",
      data: serviceRequestData(data.serviceRequestId),
    },
    client,
  );
}

export {
  createNotification,
  createNotificationsForUsers,
  getAssignedExecutorRecipientIds,
  getUnreadNotificationsCount,
  listMyNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  notifyExecutorsAssigned,
  notifyServiceRequestCompletionRejected,
  notifyServiceRequestCompletionSubmitted,
  notifyServiceRequestCreated,
  notifyServiceRequestPriorityChanged,
  notifyServiceRequestRouted,
  notifyServiceRequestStatusChanged,
};
