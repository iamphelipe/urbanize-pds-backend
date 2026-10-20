import { NotificationType, Prisma, UserRole } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";

type NotificationClient = Prisma.TransactionClient | typeof prisma;

interface EmailRecipient {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  municipalityId: string | null;
  departmentId: string | null;
}

export interface DemandEmailContent {
  type: NotificationType;
  recipientName: string;
  serviceRequestId: string;
  categoryName: string;
  description: string;
  municipalityName: string;
  departmentName: string;
  receivedAt: Date;
}

export function isDemandEmailType(type: NotificationType) {
  return type === NotificationType.SERVICE_REQUEST_ROUTED ||
    type === NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!);
}

function singleLine(value: string, limit: number) {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized;
}

export function buildDemandEmailContent(data: DemandEmailContent, webUrl = env.WEB_URL) {
  if (!isDemandEmailType(data.type)) {
    throw new Error("Tipo de notificação não habilitado para e-mail de demanda");
  }

  const assigned = data.type === NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED;
  const title = assigned ? "Nova solicitação atribuída a você" : "Nova demanda na sua secretaria";
  const introduction = assigned
    ? "Uma solicitação foi atribuída a você pela secretaria. Acesse o Urbanize para consultar os detalhes."
    : "Uma solicitação foi encaminhada para sua secretaria. Acesse o Urbanize para consultar os detalhes.";
  const protocol = data.serviceRequestId.slice(0, 8);
  const section = assigned ? "assigned-requests" : "requests";
  const link = new URL(`/dashboard/${section}/${encodeURIComponent(data.serviceRequestId)}`, webUrl).toString();
  const rows = [
    ["Protocolo", protocol],
    ["Categoria", singleLine(data.categoryName, 120)],
    ["Município", singleLine(data.municipalityName, 120)],
    ["Secretaria", singleLine(data.departmentName, 120)],
    [assigned ? "Atribuída em" : "Recebida na secretaria em", data.receivedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })],
    ["Resumo da demanda", singleLine(data.description, 240)],
  ];
  const greeting = `Olá, ${singleLine(data.recipientName, 100)}!`;
  const footer = "Este aviso é enviado apenas quando uma demanda chega à sua responsabilidade. Consulte e atualize a solicitação no painel Urbanize.";

  return {
    subject: `${title} · ${singleLine(protocol, 8)} | Urbanize`,
    text: ["URBANIZE", "Cidadania que transforma.", "", title, "", greeting, introduction, "",
      ...rows.map(([label, value]) => `${label}: ${value}`), "", `Ver solicitação no Urbanize: ${link}`, "",
      "Se necessário, entre com sua conta para acessar a solicitação.", "", footer,
      "Esta é uma mensagem automática. Não responda a este e-mail."].join("\n"),
    html: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #d9e7dc;border-radius:18px">
<tr><td style="padding:28px;background:#15803d;color:#fff"><strong style="font-size:28px">Urbanize</strong><div style="margin-top:6px;color:#dcfce7">Cidadania que transforma</div></td></tr>
<tr><td style="padding:28px"><h1 style="margin:0 0 20px;font-size:24px">${escapeHtml(title)}</h1><p>${escapeHtml(greeting)}</p><p style="line-height:1.6">${escapeHtml(introduction)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:24px 0;background:#f7faf7">${rows.map(([label, value]) => `<tr><td style="padding:12px 16px;border-bottom:1px solid #d9e7dc;word-break:break-word"><strong>${escapeHtml(label)}</strong><br>${escapeHtml(value)}</td></tr>`).join("")}</table>
<a href="${escapeHtml(link)}" style="display:inline-block;padding:14px 20px;background:#15803d;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Ver solicitação no Urbanize</a>
<p style="font-size:13px;color:#647067;line-height:1.6">Se necessário, entre com sua conta para acessar a solicitação.</p></td></tr>
<tr><td style="padding:22px 28px;background:#f7faf7;color:#647067;font-size:12px;line-height:1.6">${escapeHtml(footer)}<br><br>Esta é uma mensagem automática. Não responda a este e-mail.</td></tr>
</table></td></tr></table></body></html>`,
  };
}

export async function prepareDemandEmailDelivery(
  data: { type: NotificationType; municipalityId?: string | null; data?: Prisma.InputJsonValue },
  recipient: EmailRecipient,
  client: NotificationClient,
): Promise<Prisma.NotificationEmailDeliveryCreateWithoutNotificationInput | undefined> {
  if (!env.DEMAND_EMAIL_NOTIFICATIONS_ENABLED || !isDemandEmailType(data.type)) return;
  const expectedRole = data.type === NotificationType.SERVICE_REQUEST_ROUTED
    ? UserRole.DEPARTMENT_MANAGER : UserRole.EXECUTOR;
  if (recipient.role !== expectedRole || !recipient.departmentId || !data.municipalityId ||
    recipient.municipalityId !== data.municipalityId) return;

  const payload = data.data;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("serviceRequestId" in payload) ||
    typeof payload.serviceRequestId !== "string") return;

  const request = await client.serviceRequest.findFirst({
    where: {
      id: payload.serviceRequestId,
      municipalityId: recipient.municipalityId,
      departmentId: recipient.departmentId,
      ...(expectedRole === UserRole.EXECUTOR ? { executors: { some: { executorId: recipient.id } } } : {}),
    },
    select: { id: true, description: true, categoryName: true,
      municipality: { select: { name: true } }, department: { select: { name: true } } },
  });
  if (!request?.municipality || !request.department) return;

  const content = buildDemandEmailContent({
    type: data.type, recipientName: recipient.name, serviceRequestId: request.id,
    categoryName: request.categoryName, description: request.description,
    municipalityName: request.municipality.name, departmentName: request.department.name,
    receivedAt: new Date(),
  });
  return {
    serviceRequest: { connect: { id: request.id } },
    departmentId: recipient.departmentId,
    recipientEmail: recipient.email,
    senderEmail: env.MAIL_FROM,
    ...content,
  };
}
