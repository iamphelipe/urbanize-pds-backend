import { ServiceRequestStatus } from "@prisma/client";

import { prisma } from "../lib/prisma";

async function getExecutorDashboardStats(executorId: string) {
  const where = {
    executors: {
      some: {
        executorId,
      },
    },
  };

  const [
    totalAssigned,
    assignedToExecutor,
    inProgress,
    completed,
    latestRequests,
  ] = await Promise.all([
    prisma.serviceRequest.count({ where }),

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
        status: ServiceRequestStatus.COMPLETED,
      },
    }),

    prisma.serviceRequest.findMany({
      where,
      take: 5,
      orderBy: {
        updatedAt: "desc",
      },
      select: {
        id: true,
        description: true,
        status: true,
        categoryId: true,
        categoryName: true,
        district: true,
        city: true,
        street: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
  ]);

  return {
    totalAssigned,
    assignedToExecutor,

    // Compatibilidade temporária com consumidores do contrato anterior.
    teamAssigned: assignedToExecutor,

    inProgress,
    completed,
    latestRequests,
  };
}

export { getExecutorDashboardStats };
