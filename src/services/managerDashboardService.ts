import { prisma } from "../lib/prisma";
import { ServiceRequestStatus } from "@prisma/client";

interface ManagerDashboardStatsParams {
  municipalityId: string;
}

async function getManagerDashboardStatsService({
  municipalityId,
}: ManagerDashboardStatsParams) {
  const [
    totalRequests,
    receivedRequests,
    inProgressRequests,
    completedRequests,
    canceledRequests,
    requestsByCategory,
    requestsByDistrict,
    latestRequests,
    municipality,
  ] = await Promise.all([
    prisma.serviceRequest.count({
      where: { municipalityId },
    }),

    prisma.serviceRequest.count({
      where: {
        municipalityId,
        status: ServiceRequestStatus.RECEIVED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        municipalityId,
        status: ServiceRequestStatus.IN_PROGRESS,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        municipalityId,
        status: ServiceRequestStatus.COMPLETED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        municipalityId,
        status: ServiceRequestStatus.CANCELED,
      },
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

  return {
    municipality: {
      name: municipality?.name ?? "Município não encontrado",
      state: municipality?.state ?? "",
    },

    totalRequests,
    receivedRequests,
    inProgressRequests,
    completedRequests,
    canceledRequests,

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
