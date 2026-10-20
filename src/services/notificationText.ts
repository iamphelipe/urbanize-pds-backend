import {
  ServiceRequestPriority,
  ServiceRequestStatus,
} from "@prisma/client";

const statusLabels: Record<ServiceRequestStatus, string> = {
  RECEIVED: "Recebida",
  IN_ANALYSIS: "Em análise",
  FORWARDED_TO_DEPARTMENT: "Encaminhada para a secretaria",
  TEAM_ASSIGNED: "Equipe atribuída",
  ASSIGNED_TO_EXECUTOR: "Atribuída ao executor",
  IN_PROGRESS: "Em andamento",
  WAITING_DEPARTMENT_VALIDATION: "Aguardando validação da secretaria",
  COMPLETED: "Concluída",
  RETURNED: "Devolvida para análise",
  CANCELED: "Cancelada",
};

const priorityLabels: Record<ServiceRequestPriority, string> = {
  LOW: "Baixa",
  NORMAL: "Normal",
  HIGH: "Alta",
  URGENT: "Urgente",
};

export function getServiceRequestStatusLabel(status: ServiceRequestStatus) {
  return statusLabels[status];
}

export function getServiceRequestPriorityLabel(
  priority: ServiceRequestPriority,
) {
  return priorityLabels[priority];
}
