import { ServiceRequestStatus, UserRole } from "@prisma/client";

import { prisma } from "../lib/prisma";

async function getAdminDashboardStats() {
  const [
    totalUsers,
    totalManagers,
    totalMunicipalities,
    totalRequests,
    pendingRequests,
    completedRequests,
    canceledRequests,
  ] = await Promise.all([
    prisma.user.count(),

    prisma.user.count({
      where: {
        role: UserRole.MANAGER,
      },
    }),

    prisma.municipality.count(),

    prisma.serviceRequest.count(),

    prisma.serviceRequest.count({
      where: {
        status: {
          notIn: [
            ServiceRequestStatus.COMPLETED,
            ServiceRequestStatus.CANCELED,
          ],
        },
      },
    }),

    prisma.serviceRequest.count({
      where: {
        status: ServiceRequestStatus.COMPLETED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        status: ServiceRequestStatus.CANCELED,
      },
    }),
  ]);

  return {
    totalUsers,
    totalManagers,
    totalMunicipalities,
    totalRequests,
    pendingRequests,
    completedRequests,
    canceledRequests,
  };
}

export {
  getAdminDashboardStats,
};