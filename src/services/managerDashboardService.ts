import { prisma } from "../lib/prisma";
import { ServiceRequestStatus } from "@prisma/client";
import { pendingServiceRequestStatuses } from "../constants/serviceRequestStatuses";

interface ManagerDashboardStatsParams {
  municipalityId: string;
}

async function getManagerDashboardStatsService({
  municipalityId,
}: ManagerDashboardStatsParams) {
  const [
    statusCounts,
    requestsByCategory,
    requestsByDistrict,
    latestRequests,
    municipality,
  ] = await Promise.all([
    prisma.serviceRequest.groupBy({
      by: ["status"],
      where: { municipalityId },
      _count: { _all: true },
    }),

    prisma.serviceRequest.groupBy({
      by: ["categoryName"],
      where: {
        municipalityId,
      },
      _count: {
        categoryName: true,
      },
    }),

    prisma.serviceRequest.groupBy({
      by: ["district"],
      where: {
        municipalityId,
      },
      _count: {
        district: true,
      },
      orderBy: {
        _count: {
          district: "desc",
        },
      },
      take: 5,
    }),

    prisma.serviceRequest.findMany({
      where: {
        municipalityId,
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 5,
      select: {
        id: true,
        categoryId: true,
        categoryName: true,
        district: true,
        status: true,
        createdAt: true,
      },
    }),

    prisma.municipality.findUnique({
      where: {
        id: municipalityId,
      },
      select: {
        name: true,
        state: true,
      },
    }),
  ]);

  const countByStatus = new Map(statusCounts.map(({ status, _count }) => [status, _count._all]));
  const count = (status: ServiceRequestStatus) => countByStatus.get(status) ?? 0;

  return {
    municipality: {
      name: municipality?.name ?? "Município não encontrado",
      state: municipality?.state ?? "",
    },

    totalRequests: statusCounts.reduce((total, item) => total + item._count._all, 0),
    statusBreakdown: Object.values(ServiceRequestStatus).map((status) => ({
      status,
      total: count(status),
    })),
    receivedRequests: count(ServiceRequestStatus.RECEIVED),
    pendingRequests: pendingServiceRequestStatuses.reduce((total, status) => total + count(status), 0),
    inProgressRequests: count(ServiceRequestStatus.IN_PROGRESS),
    completedRequests: count(ServiceRequestStatus.COMPLETED),
    canceledRequests: count(ServiceRequestStatus.CANCELED),

    categories: requestsByCategory.map((item) => ({
      categoryName: item.categoryName,
      total: item._count.categoryName,
    })),

    districts: requestsByDistrict.map((item) => ({
      district: item.district,
      total: item._count.district,
    })),

    latestRequests: latestRequests.map((request) => ({
      id: request.id,
      categoryId: request.categoryId,
      categoryName: request.categoryName,
      district: request.district,
      status: request.status,
      createdAt: request.createdAt,
    })),
  };
}

export { getManagerDashboardStatsService };
