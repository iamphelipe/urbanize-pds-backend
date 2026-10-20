import { randomUUID } from "node:crypto";
import { NotificationType, Prisma, UserRole } from "@prisma/client";
import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import { reportWorkerError } from "../monitoring/reportWorkerError";
import { demandEmailTransport, DemandEmailTransport, DemandEmailTransportError } from "../services/demandEmailTransport";
import { isDemandEmailType } from "../services/notificationEmailService";

const WORKER_INTERVAL_MS = 30_000;
const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 6;
// Resend retains idempotency keys for 24h. Never resend after that window.
const DELIVERY_TTL_MS = 23 * 60 * 60_000;
const BATCH_SIZE = 20;

const deliveryInclude = {
  notification: { select: { type: true, municipalityId: true, user: { select: {
    id: true, email: true, isActive: true, role: true, municipalityId: true, departmentId: true,
  } } } },
  serviceRequest: { select: { status: true, municipalityId: true, departmentId: true,
    executors: { select: { executorId: true } } } },
} satisfies Prisma.NotificationEmailDeliveryInclude;

export type ClaimedNotificationEmail = Prisma.NotificationEmailDeliveryGetPayload<{
  include: typeof deliveryInclude;
}> & { leaseToken: string };

export interface NotificationEmailRepository {
  claimNext(now: Date): Promise<ClaimedNotificationEmail | null>;
  ownsLease(delivery: ClaimedNotificationEmail, now: Date): Promise<boolean>;
  finish(delivery: ClaimedNotificationEmail, status: "SENT" | "FAILED" | "SKIPPED", now: Date, code?: string, providerMessageId?: string): Promise<boolean>;
  retry(delivery: ClaimedNotificationEmail, nextAttemptAt: Date, code: string): Promise<boolean>;
}

function claimableWhere(now: Date): Prisma.NotificationEmailDeliveryWhereInput {
  return { OR: [
    { status: "PENDING", nextAttemptAt: { lte: now } },
    { status: "PROCESSING", OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
  ] };
}

function ownedLeaseWhere(delivery: ClaimedNotificationEmail): Prisma.NotificationEmailDeliveryWhereInput {
  return { id: delivery.id, status: "PROCESSING", leaseToken: delivery.leaseToken };
}

export class PrismaNotificationEmailRepository implements NotificationEmailRepository {
  async claimNext(now: Date) {
    const candidates = await prisma.notificationEmailDelivery.findMany({
      where: claimableWhere(now), orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
      take: BATCH_SIZE, select: { id: true },
    });
    for (const candidate of candidates) {
      const leaseToken = randomUUID();
      const claim = await prisma.notificationEmailDelivery.updateMany({
        where: { id: candidate.id, ...claimableWhere(now) },
        data: { status: "PROCESSING", leaseToken, leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
          attemptCount: { increment: 1 } },
      });
      if (claim.count !== 1) continue;
      const delivery = await prisma.notificationEmailDelivery.findFirst({
        where: { id: candidate.id, leaseToken, status: "PROCESSING" }, include: deliveryInclude,
      });
      if (delivery) return { ...delivery, leaseToken };
    }
    return null;
  }

  async ownsLease(delivery: ClaimedNotificationEmail, now: Date) {
    return (await prisma.notificationEmailDelivery.count({
      where: { ...ownedLeaseWhere(delivery), leaseExpiresAt: { gt: now } },
    })) === 1;
  }

  async finish(delivery: ClaimedNotificationEmail, status: "SENT" | "FAILED" | "SKIPPED", now: Date, code?: string, providerMessageId?: string) {
    const updated = await prisma.notificationEmailDelivery.updateMany({
      where: ownedLeaseWhere(delivery),
      data: { status, completedAt: now, leaseToken: null, leaseExpiresAt: null,
        lastErrorCode: code ?? null, providerMessageId: providerMessageId ?? null },
    });
    return updated.count === 1;
  }

  async retry(delivery: ClaimedNotificationEmail, nextAttemptAt: Date, code: string) {
    const updated = await prisma.notificationEmailDelivery.updateMany({
      where: ownedLeaseWhere(delivery),
      data: { status: "PENDING", nextAttemptAt, leaseToken: null, leaseExpiresAt: null, lastErrorCode: code },
    });
    return updated.count === 1;
  }
}

export function emailDeliverySkipReason(delivery: ClaimedNotificationEmail, now: Date): string | undefined {
  if (now.getTime() - delivery.createdAt.getTime() >= DELIVERY_TTL_MS) return "EMAIL_EXPIRED";
  const { notification, serviceRequest } = delivery;
  const user = notification.user;
  if (!isDemandEmailType(notification.type)) return "UNSUPPORTED_NOTIFICATION_TYPE";
  if (!user.isActive || user.email !== delivery.recipientEmail) return "RECIPIENT_CHANGED_OR_INACTIVE";
  if (!notification.municipalityId || user.municipalityId !== notification.municipalityId ||
    serviceRequest.municipalityId !== notification.municipalityId ||
    user.departmentId !== delivery.departmentId || serviceRequest.departmentId !== delivery.departmentId) {
    return "RECIPIENT_NO_LONGER_RESPONSIBLE";
  }
  if (serviceRequest.status === "CANCELED" || serviceRequest.status === "COMPLETED") return "REQUEST_CLOSED";
  if (notification.type === NotificationType.SERVICE_REQUEST_ROUTED) {
    if (user.role !== UserRole.DEPARTMENT_MANAGER) return "RECIPIENT_ROLE_CHANGED";
  } else if (user.role !== UserRole.EXECUTOR ||
    !serviceRequest.executors.some((assignment) => assignment.executorId === user.id)) {
    return "EXECUTOR_NO_LONGER_ASSIGNED";
  }
}

export async function processClaimedNotificationEmail(
  delivery: ClaimedNotificationEmail,
  repository: NotificationEmailRepository,
  transport: DemandEmailTransport,
  now = new Date(),
): Promise<"sent" | "failed" | "skipped" | "retried" | "ignored"> {
  if (!await repository.ownsLease(delivery, now)) return "ignored";
  const skipReason = emailDeliverySkipReason(delivery, now);
  if (skipReason) return await repository.finish(delivery, "SKIPPED", now, skipReason) ? "skipped" : "ignored";
  if (delivery.attemptCount > MAX_ATTEMPTS) {
    return await repository.finish(delivery, "FAILED", now, "MAX_ATTEMPTS_REACHED") ? "failed" : "ignored";
  }

  let messageId: string;
  try {
    messageId = await transport.send({ from: delivery.senderEmail, to: delivery.recipientEmail,
      subject: delivery.subject, text: delivery.text, html: delivery.html },
    `urbanize-demand-email/${delivery.id}`);
  } catch (error) {
    const code = error instanceof DemandEmailTransportError ? error.code : "EMAIL_TRANSPORT_ERROR";
    const retryable = !(error instanceof DemandEmailTransportError) || error.retryable;
    if (retryable && delivery.attemptCount < MAX_ATTEMPTS) {
      const retryAt = new Date(now.getTime() + Math.min(30_000 * 2 ** (delivery.attemptCount - 1), 15 * 60_000));
      return await repository.retry(delivery, retryAt, code) ? "retried" : "ignored";
    }
    return await repository.finish(delivery, "FAILED", now, code) ? "failed" : "ignored";
  }
  // A persistence failure after provider acceptance must retain the same key/payload.
  return await repository.finish(delivery, "SENT", now, undefined, messageId) ? "sent" : "ignored";
}

export async function runNotificationEmailWorkerOnce(
  repository: NotificationEmailRepository = new PrismaNotificationEmailRepository(),
  transport: DemandEmailTransport = demandEmailTransport,
  clock: () => Date = () => new Date(),
) {
  const result = { claimed: 0, sent: 0, failed: 0, skipped: 0, retried: 0, ignored: 0 };
  for (let index = 0; index < BATCH_SIZE; index++) {
    const delivery = await repository.claimNext(clock());
    if (!delivery) break;
    result.claimed++;
    try {
      result[await processClaimedNotificationEmail(delivery, repository, transport, clock())]++;
    } catch (error) {
      reportWorkerError("notification-email", error, { deliveryId: delivery.id });
    }
  }
  return result;
}

let workerTimer: ReturnType<typeof setInterval> | undefined;
let workerIsRunning = false;

async function runScheduledWorker() {
  if (workerIsRunning) return;
  workerIsRunning = true;
  try {
    const result = await runNotificationEmailWorkerOnce();
    if (result.claimed) console.log("[DemandEmail] Lote processado", result);
  } catch (error) {
    reportWorkerError("notification-email", error);
    console.error("[DemandEmail] Falha no worker", { errorName: error instanceof Error ? error.name : "UnknownError" });
  } finally {
    workerIsRunning = false;
  }
}

export function startNotificationEmailWorker() {
  if (env.NODE_ENV === "test" || !env.DEMAND_EMAIL_NOTIFICATIONS_ENABLED ||
    env.MAIL_TRANSPORT !== "resend" || workerTimer) return;
  void runScheduledWorker();
  workerTimer = setInterval(() => { void runScheduledWorker(); }, WORKER_INTERVAL_MS);
  workerTimer.unref();
}
