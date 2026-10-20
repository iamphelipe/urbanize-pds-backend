import { Prisma, ServiceRequestStatus, UserRole } from "@prisma/client";

import { prisma } from "../lib/prisma";

interface DepartmentDashboardStatsParams {
  municipalityId: string;
  departmentId: string;
}

async function getDepartmentDashboardStatsService({
  municipalityId,
  departmentId,
}: DepartmentDashboardStatsParams) {
  const requestWhere: Prisma.ServiceRequestWhereInput = {
    municipalityId,
    departmentId,
  };

  const [
    department,
    totalRequests,
    forwardedToDepartment,
    assignedToExecutor,
    inProgress,
    waitingDepartmentValidation,
    completed,
    canceled,
    activeExecutors,
    latestRequests,
  ] = await Promise.all([
    prisma.department.findFirst({
      where: {
        id: departmentId,
        municipalityId,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        description: true,
      },
    }),

    prisma.serviceRequest.count({
      where: requestWhere,
    }),

    prisma.serviceRequest.count({
      where: {
        ...requestWhere,
        status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...requestWhere,
        status: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...requestWhere,
        status: ServiceRequestStatus.IN_PROGRESS,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...requestWhere,
        status: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...requestWhere,
        status: ServiceRequestStatus.COMPLETED,
      },
    }),

    prisma.serviceRequest.count({
      where: {
        ...requestWhere,
        status: ServiceRequestStatus.CANCELED,
      },
    }),

    prisma.user.count({
      where: {
        municipalityId,
        departmentId,
        role: UserRole.EXECUTOR,
        isActive: true,
      },
    }),

    prisma.serviceRequest.findMany({
      where: requestWhere,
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
        priority: true,
        street: true,
        district: true,
        city: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
  ]);

  if (!department) {
    throw new Error("Secretaria não encontrada");
  }

  return {
    department,
    totalRequests,
    forwardedToDepartment,
    assignedToExecutor,
    inProgress,
    waitingDepartmentValidation,
    completed,
    canceled,
    activeExecutors,
    latestRequests,
  };
}

export { getDepartmentDashboardStatsService };
