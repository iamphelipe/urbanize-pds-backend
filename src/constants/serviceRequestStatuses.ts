import { ServiceRequestStatus } from "@prisma/client";

const nonPendingStatuses = new Set<ServiceRequestStatus>([
  ServiceRequestStatus.IN_PROGRESS,
  ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
  ServiceRequestStatus.COMPLETED,
  ServiceRequestStatus.CANCELED,
]);

export const pendingServiceRequestStatuses = Object.values(ServiceRequestStatus)
  .filter((status) => !nonPendingStatuses.has(status));
