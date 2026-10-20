import { reportWorkerError } from "../monitoring/reportWorkerError";
import {
  PushDeliveryStatus,
  type Prisma,
} from "@prisma/client";

import { env } from "../config/env";
import { prisma } from "../lib/prisma";
import {
  expoPushTransport,
  type ExpoPushMessage,
  type ExpoPushReceipt,
  type ExpoPushTicket,
  type ExpoPushTransport,
} from "../services/expoPushService";

const PUSH_TTL_SECONDS = 24 * 60 * 60;
const PUSH_TTL_MS = PUSH_TTL_SECONDS * 1000;
const PUSH_WORKER_INTERVAL_MS = 30 * 1000;
const PUSH_LEASE_MS = 5 * 60 * 1000;
const PUSH_BATCH_SIZE = 100;
const RECEIPT_BATCH_SIZE = 1000;
const RECEIPT_INITIAL_DELAY_MS = 15 * 60 * 1000;
const MAX_SEND_ATTEMPTS = 5;
const MAX_RECEIPT_ATTEMPTS = 16;
const MAX_ERROR_MESSAGE_LENGTH = 500;
const MAX_ERROR_CODE_LENGTH = 100;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ClaimedPushDelivery = Prisma.PushDeliveryGetPayload<{
  include: {
    notification: {
      select: {
        id: true;
        title: true;
        message: true;
        data: true;
        createdAt: true;
      };
    };
    pushToken: {
      select: {
        id: true;
        userId: true;
        expoPushToken: true;
        isActive: true;
      };
    };
  };
}> & {
  claimedUntil: Date;
};

type ClaimedReceiptDelivery = Prisma.PushDeliveryGetPayload<{
  select: {
    id: true;
    pushTokenId: true;
    userId: true;
    ticketId: true;
    ticketedAt: true;
    createdAt: true;
    receiptAttempts: true;
  };
}> & {
  ticketId: string;
  claimedUntil: Date;
};

export interface PushWorkerResult {
  claimed: number;
  sent: number;
  ticketed: number;
  providerAccepted: number;
  failed: number;
  skipped: number;
  rescheduled: number;
}

function emptyResult(): PushWorkerResult {
  return {
    claimed: 0,
    sent: 0,
    ticketed: 0,
    providerAccepted: 0,
    failed: 0,
    skipped: 0,
    rescheduled: 0,
  };
}

function mergeResults(...results: PushWorkerResult[]) {
  return results.reduce<PushWorkerResult>((total, result) => {
    for (const key of Object.keys(total) as Array<keyof PushWorkerResult>) {
      total[key] += result[key];
    }

    return total;
  }, emptyResult());
}

function sanitizeErrorMessage(message: unknown) {
  if (typeof message !== "string" || message.trim() === "") {
    return null;
  }

  return message
    .replace(
      /(?:ExpoPushToken|ExponentPushToken)\[[^\]]*\]/g,
      "[push-token-redacted]",
    )
    .slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function sanitizeErrorCode(code: unknown, fallback: string) {
  if (typeof code !== "string" || code.trim() === "") {
    return fallback;
  }

  return code
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, MAX_ERROR_CODE_LENGTH);
}

function logPersistenceError(
  stage: "send" | "ticket" | "receipt",
  deliveryId: string,
  error: unknown,
) {
  const errorCode =
    error && typeof error === "object" && "code" in error
      ? sanitizeErrorCode(error.code, "PERSISTENCE_ERROR")
      : "PERSISTENCE_ERROR";

      reportWorkerError("push-notifications", error, {
        stage,
        deliveryId,
      });

  console.error("[PushNotifications] Falha ao persistir resultado", {
    stage,
    deliveryId,
    errorCode,
    errorName: error instanceof Error ? error.name : "UnknownError",
  });
}

function sendBackoffMs(attemptNumber: number) {
  return 60 * 1000 * 2 ** Math.max(0, Math.min(attemptNumber - 1, 4));
}

function receiptBackoffMs(attemptNumber: number) {
  return Math.min(
    2 * 60 * 60 * 1000,
    RECEIPT_INITIAL_DELAY_MS * 2 ** Math.max(0, Math.min(attemptNumber - 1, 3)),
  );
}

function isExpired(createdAt: Date, now: Date) {
  return now.getTime() - createdAt.getTime() >= PUSH_TTL_MS;
}

function remainingTtlSeconds(delivery: ClaimedPushDelivery, now: Date) {
  const createdAt = Math.min(
    delivery.createdAt.getTime(),
    delivery.notification.createdAt.getTime(),
  );
  const remainingMs = createdAt + PUSH_TTL_MS - now.getTime();

  return Math.min(PUSH_TTL_SECONDS, Math.floor(remainingMs / 1000));
}

function serviceRequestIdFromData(data: Prisma.JsonValue) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return undefined;
  }

  const serviceRequestId = data.serviceRequestId;

  return typeof serviceRequestId === "string" && UUID_PATTERN.test(serviceRequestId)
    ? serviceRequestId
    : undefined;
}

function buildPushMessage(
  delivery: ClaimedPushDelivery,
  ttl: number,
): ExpoPushMessage {
  const serviceRequestId = serviceRequestIdFromData(delivery.notification.data);

  return {
    to: delivery.pushToken.expoPushToken,
    title: delivery.notification.title,
    body: delivery.notification.message,
    sound: "default",
    channelId: "default",
    ttl,
    data: {
      notificationId: delivery.notification.id,
      ...(serviceRequestId ? { serviceRequestId } : {}),
    },
  };
}

function sendClaimWhere(deliveryId: string, now: Date) {
  return {
    id: deliveryId,
    OR: [
      {
        status: PushDeliveryStatus.PENDING,
        nextAttemptAt: { lte: now },
        OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
      },
      {
        status: PushDeliveryStatus.PROCESSING,
        lockedUntil: { lte: now },
      },
    ],
  } satisfies Prisma.PushDeliveryWhereInput;
}

async function claimPendingDeliveries(now: Date) {
  const candidates = await prisma.pushDelivery.findMany({
    where: {
      OR: [
        {
          status: PushDeliveryStatus.PENDING,
          nextAttemptAt: { lte: now },
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
        },
        {
          status: PushDeliveryStatus.PROCESSING,
          lockedUntil: { lte: now },
        },
      ],
    },
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
    take: PUSH_BATCH_SIZE,
    select: { id: true },
  });
  const claimed: ClaimedPushDelivery[] = [];

  for (const candidate of candidates) {
    const claimedUntil = new Date(now.getTime() + PUSH_LEASE_MS);
    const claim = await prisma.pushDelivery.updateMany({
      where: sendClaimWhere(candidate.id, now),
      data: {
        status: PushDeliveryStatus.PROCESSING,
        lockedUntil: claimedUntil,
      },
    });

    if (claim.count !== 1) {
      continue;
    }

    const delivery = await prisma.pushDelivery.findUnique({
      where: { id: candidate.id },
      include: {
        notification: {
          select: {
            id: true,
            title: true,
            message: true,
            data: true,
            createdAt: true,
          },
        },
        pushToken: {
          select: {
            id: true,
            userId: true,
            expoPushToken: true,
            isActive: true,
          },
        },
      },
    });

    if (delivery) {
      claimed.push({ ...delivery, claimedUntil });
    }
  }

  return claimed;
}

function activeSendLeaseWhere(delivery: ClaimedPushDelivery) {
  return {
    id: delivery.id,
    status: PushDeliveryStatus.PROCESSING,
    lockedUntil: delivery.claimedUntil,
  } satisfies Prisma.PushDeliveryWhereInput;
}

async function markSkipped(
  delivery: ClaimedPushDelivery,
  code: string,
  now: Date,
) {
  return prisma.pushDelivery.updateMany({
    where: activeSendLeaseWhere(delivery),
    data: {
      status: PushDeliveryStatus.SKIPPED,
      lockedUntil: null,
      lastErrorCode: code,
      lastErrorMessage: null,
      completedAt: now,
    },
  });
}

async function markFailedAndMaybeDeactivate(
  delivery: Pick<ClaimedPushDelivery, "id" | "claimedUntil" | "pushTokenId" | "userId">,
  code: string,
  message: string | null,
  now: Date,
  deactivateToken: boolean,
) {
  return prisma.$transaction(async (transaction) => {
    const updated = await transaction.pushDelivery.updateMany({
      where: {
        id: delivery.id,
        status: PushDeliveryStatus.PROCESSING,
        lockedUntil: delivery.claimedUntil,
      },
      data: {
        status: PushDeliveryStatus.FAILED,
        lockedUntil: null,
        lastErrorCode: code,
        lastErrorMessage: message,
        completedAt: now,
      },
    });

    if (updated.count === 1 && deactivateToken) {
      await transaction.pushToken.updateMany({
        where: {
          id: delivery.pushTokenId,
          userId: delivery.userId,
          isActive: true,
        },
        data: { isActive: false },
      });
    }

    return updated;
  });
}

async function rescheduleSend(
  delivery: ClaimedPushDelivery,
  code: string,
  message: string | null,
  now: Date,
) {
  if (delivery.attemptCount >= MAX_SEND_ATTEMPTS) {
    return markFailedAndMaybeDeactivate(
      delivery,
      code,
      message,
      now,
      false,
    );
  }

  return prisma.pushDelivery.updateMany({
    where: activeSendLeaseWhere(delivery),
    data: {
      status: PushDeliveryStatus.PENDING,
      nextAttemptAt: new Date(
        now.getTime() + sendBackoffMs(delivery.attemptCount),
      ),
      lockedUntil: null,
      lastErrorCode: code,
      lastErrorMessage: message,
    },
  });
}

async function beginSendAttempt(
  delivery: ClaimedPushDelivery,
  now: Date,
): Promise<
  | { outcome: "started"; delivery: ClaimedPushDelivery }
  | { outcome: "failed" }
  | { outcome: "ignored" }
> {
  if (delivery.attemptCount >= MAX_SEND_ATTEMPTS) {
    const updated = await markFailedAndMaybeDeactivate(
      delivery,
      "MAX_SEND_ATTEMPTS_REACHED",
      "Limite de tentativas de envio atingido",
      now,
      false,
    );

    return { outcome: updated.count === 1 ? "failed" : "ignored" };
  }

  const updated = await prisma.pushDelivery.updateMany({
    where: {
      ...activeSendLeaseWhere(delivery),
      attemptCount: delivery.attemptCount,
    },
    data: {
      attemptCount: { increment: 1 },
    },
  });

  if (updated.count !== 1) {
    return { outcome: "ignored" };
  }

  return {
    outcome: "started",
    delivery: {
      ...delivery,
      attemptCount: delivery.attemptCount + 1,
    },
  };
}

async function handleTicket(
  delivery: ClaimedPushDelivery,
  ticket: ExpoPushTicket | undefined,
  now: Date,
) {
  if (!ticket) {
    const updated = await rescheduleSend(
      delivery,
      "EXPO_TICKET_MISSING",
      "O Expo não retornou ticket para a mensagem",
      now,
    );
    return updated.count === 1 ? "rescheduled" : "ignored";
  }

  if (ticket.status === "ok") {
    const updated = await prisma.pushDelivery.updateMany({
      where: activeSendLeaseWhere(delivery),
      data: {
        status: PushDeliveryStatus.TICKETED,
        ticketId: ticket.id,
        ticketedAt: now,
        receiptCheckAt: new Date(now.getTime() + RECEIPT_INITIAL_DELAY_MS),
        lockedUntil: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    return updated.count === 1 ? "ticketed" : "ignored";
  }

  const errorCode = sanitizeErrorCode(
    ticket.details?.error,
    "EXPO_TICKET_ERROR",
  );
  const errorMessage = sanitizeErrorMessage(ticket.message);

  if (errorCode === "MessageRateExceeded") {
    const updated = await rescheduleSend(
      delivery,
      errorCode,
      errorMessage,
      now,
    );
    return updated.count === 1 ? "rescheduled" : "ignored";
  }

  const updated = await markFailedAndMaybeDeactivate(
    delivery,
    errorCode,
    errorMessage,
    now,
    errorCode === "DeviceNotRegistered",
  );
  return updated.count === 1 ? "failed" : "ignored";
}

export async function processPendingPushDeliveries(
  transport: ExpoPushTransport = expoPushTransport,
  now = new Date(),
) {
  const result = emptyResult();
  const claimed = await claimPendingDeliveries(now);
  result.claimed = claimed.length;

  const sendable: Array<{
    delivery: ClaimedPushDelivery;
    message: ExpoPushMessage;
  }> = [];

  for (const delivery of claimed) {
    try {
      const ttl = remainingTtlSeconds(delivery, now);

      if (ttl < 1) {
        const updated = await markSkipped(delivery, "PUSH_EXPIRED", now);
        result.skipped += updated.count;
        continue;
      }

      if (delivery.pushToken.userId !== delivery.userId) {
        const updated = await markSkipped(
          delivery,
          "PUSH_TOKEN_OWNERSHIP_CHANGED",
          now,
        );
        result.skipped += updated.count;
        continue;
      }

      if (!delivery.pushToken.isActive) {
        const updated = await markSkipped(delivery, "PUSH_TOKEN_INACTIVE", now);
        result.skipped += updated.count;
        continue;
      }

      if (!transport.isExpoPushToken(delivery.pushToken.expoPushToken)) {
        const updated = await markFailedAndMaybeDeactivate(
          delivery,
          "INVALID_EXPO_PUSH_TOKEN",
          "Token incompatível com o formato aceito pelo Expo",
          now,
          true,
        );
        result.failed += updated.count;
        continue;
      }

      const attempt = await beginSendAttempt(delivery, now);

      if (attempt.outcome === "failed") {
        result.failed += 1;
        continue;
      }

      if (attempt.outcome === "ignored") {
        continue;
      }

      sendable.push({
        delivery: attempt.delivery,
        message: buildPushMessage(attempt.delivery, ttl),
      });
    } catch (error) {
      logPersistenceError("send", delivery.id, error);
    }
  }

  const chunks = transport.chunkPushNotifications(
    sendable.map((entry) => entry.message),
  );
  let cursor = 0;

  for (const chunk of chunks) {
    const chunkEntries = sendable.slice(cursor, cursor + chunk.length);
    cursor += chunk.length;

    let tickets: ExpoPushTicket[];

    try {
      tickets = await transport.sendPushNotificationsAsync(chunk);
      result.sent += chunkEntries.length;
    } catch {
      for (const entry of chunkEntries) {
        try {
          const updated = await rescheduleSend(
            entry.delivery,
            "EXPO_TRANSPORT_ERROR",
            "Falha temporária ao comunicar com o Expo",
            now,
          );

          if (updated.count === 1) {
            const reachedLimit =
              entry.delivery.attemptCount >= MAX_SEND_ATTEMPTS;
            result[reachedLimit ? "failed" : "rescheduled"] += 1;
          }
        } catch (error) {
          logPersistenceError("send", entry.delivery.id, error);
        }
      }

      continue;
    }

    for (let index = 0; index < chunkEntries.length; index += 1) {
      const entry = chunkEntries[index];

      try {
        const outcome = await handleTicket(
          entry.delivery,
          tickets[index],
          now,
        );

        if (outcome === "ticketed") result.ticketed += 1;
        if (outcome === "failed") result.failed += 1;
        if (outcome === "rescheduled") result.rescheduled += 1;
      } catch (error) {
        logPersistenceError("ticket", entry.delivery.id, error);
      }
    }
  }

  return result;
}

function receiptClaimWhere(deliveryId: string, now: Date) {
  return {
    id: deliveryId,
    status: PushDeliveryStatus.TICKETED,
    ticketId: { not: null },
    receiptCheckAt: { lte: now },
    OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
  } satisfies Prisma.PushDeliveryWhereInput;
}

async function claimReceiptDeliveries(now: Date) {
  const candidates = await prisma.pushDelivery.findMany({
    where: {
      status: PushDeliveryStatus.TICKETED,
      ticketId: { not: null },
      receiptCheckAt: { lte: now },
      OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }],
    },
    orderBy: [{ receiptCheckAt: "asc" }, { createdAt: "asc" }],
    take: RECEIPT_BATCH_SIZE,
    select: { id: true },
  });
  const claimed: ClaimedReceiptDelivery[] = [];

  for (const candidate of candidates) {
    const claimedUntil = new Date(now.getTime() + PUSH_LEASE_MS);
    const claim = await prisma.pushDelivery.updateMany({
      where: receiptClaimWhere(candidate.id, now),
      data: { lockedUntil: claimedUntil },
    });

    if (claim.count !== 1) continue;

    const delivery = await prisma.pushDelivery.findUnique({
      where: { id: candidate.id },
      select: {
        id: true,
        pushTokenId: true,
        userId: true,
        ticketId: true,
        ticketedAt: true,
        createdAt: true,
        receiptAttempts: true,
      },
    });

    if (delivery?.ticketId) {
      claimed.push({ ...delivery, ticketId: delivery.ticketId, claimedUntil });
    }
  }

  return claimed;
}

function activeReceiptLeaseWhere(delivery: ClaimedReceiptDelivery) {
  return {
    id: delivery.id,
    status: PushDeliveryStatus.TICKETED,
    ticketId: delivery.ticketId,
    lockedUntil: delivery.claimedUntil,
  } satisfies Prisma.PushDeliveryWhereInput;
}

async function failReceipt(
  delivery: ClaimedReceiptDelivery,
  code: string,
  message: string | null,
  now: Date,
  deactivateToken: boolean,
) {
  return prisma.$transaction(async (transaction) => {
    const updated = await transaction.pushDelivery.updateMany({
      where: activeReceiptLeaseWhere(delivery),
      data: {
        status: PushDeliveryStatus.FAILED,
        receiptAttempts: { increment: 1 },
        lockedUntil: null,
        lastErrorCode: code,
        lastErrorMessage: message,
        completedAt: now,
      },
    });

    if (updated.count === 1 && deactivateToken) {
      await transaction.pushToken.updateMany({
        where: {
          id: delivery.pushTokenId,
          userId: delivery.userId,
          isActive: true,
        },
        data: { isActive: false },
      });
    }

    return updated;
  });
}

async function rescheduleMissingReceipt(
  delivery: ClaimedReceiptDelivery,
  now: Date,
  code = "RECEIPT_PENDING",
) {
  const nextAttempt = delivery.receiptAttempts + 1;
  const receiptStartedAt = delivery.ticketedAt ?? delivery.createdAt;

  if (
    nextAttempt >= MAX_RECEIPT_ATTEMPTS ||
    isExpired(receiptStartedAt, now)
  ) {
    return failReceipt(
      delivery,
      "RECEIPT_NOT_AVAILABLE",
      "Receipt não disponibilizado dentro do limite de consulta",
      now,
      false,
    );
  }

  return prisma.pushDelivery.updateMany({
    where: activeReceiptLeaseWhere(delivery),
    data: {
      receiptAttempts: { increment: 1 },
      receiptCheckAt: new Date(now.getTime() + receiptBackoffMs(nextAttempt)),
      lockedUntil: null,
      lastErrorCode: code,
      lastErrorMessage: null,
    },
  });
}

async function handleReceipt(
  delivery: ClaimedReceiptDelivery,
  receipt: ExpoPushReceipt | undefined,
  now: Date,
) {
  if (!receipt) {
    const updated = await rescheduleMissingReceipt(delivery, now);
    const terminal =
      delivery.receiptAttempts + 1 >= MAX_RECEIPT_ATTEMPTS ||
      isExpired(delivery.ticketedAt ?? delivery.createdAt, now);
    return updated.count === 1
      ? terminal
        ? "failed"
        : "rescheduled"
      : "ignored";
  }

  if (receipt.status === "ok") {
    const updated = await prisma.pushDelivery.updateMany({
      where: activeReceiptLeaseWhere(delivery),
      data: {
        status: PushDeliveryStatus.PROVIDER_ACCEPTED,
        receiptAttempts: { increment: 1 },
        lockedUntil: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        completedAt: now,
      },
    });
    return updated.count === 1 ? "accepted" : "ignored";
  }

  const errorCode = sanitizeErrorCode(
    receipt.details?.error,
    "EXPO_RECEIPT_ERROR",
  );
  const updated = await failReceipt(
    delivery,
    errorCode,
    sanitizeErrorMessage(receipt.message),
    now,
    errorCode === "DeviceNotRegistered",
  );
  return updated.count === 1 ? "failed" : "ignored";
}

export async function processPushReceipts(
  transport: ExpoPushTransport = expoPushTransport,
  now = new Date(),
) {
  const result = emptyResult();
  const claimed = await claimReceiptDeliveries(now);
  result.claimed = claimed.length;

  const eligible: ClaimedReceiptDelivery[] = [];

  for (const delivery of claimed) {
    if (isExpired(delivery.ticketedAt ?? delivery.createdAt, now)) {
      const updated = await failReceipt(
        delivery,
        "RECEIPT_NOT_AVAILABLE",
        "Receipt não disponibilizado dentro de 24 horas",
        now,
        false,
      );
      result.failed += updated.count;
      continue;
    }

    eligible.push(delivery);
  }

  const chunks = transport.chunkPushNotificationReceiptIds(
    eligible.map((delivery) => delivery.ticketId),
  );

  for (const chunk of chunks) {
    const byTicketId = new Map(
      eligible
        .filter((delivery) => chunk.includes(delivery.ticketId))
        .map((delivery) => [delivery.ticketId, delivery]),
    );

    let receipts: Record<string, ExpoPushReceipt>;

    try {
      receipts = await transport.getPushNotificationReceiptsAsync(chunk);
    } catch {
      for (const delivery of byTicketId.values()) {
        try {
          const updated = await rescheduleMissingReceipt(
            delivery,
            now,
            "EXPO_RECEIPT_TRANSPORT_ERROR",
          );
          const terminal =
            delivery.receiptAttempts + 1 >= MAX_RECEIPT_ATTEMPTS ||
            isExpired(delivery.ticketedAt ?? delivery.createdAt, now);

          if (updated.count === 1) {
            result[terminal ? "failed" : "rescheduled"] += 1;
          }
        } catch (error) {
          logPersistenceError("receipt", delivery.id, error);
        }
      }

      continue;
    }

    for (const ticketId of chunk) {
      const delivery = byTicketId.get(ticketId);
      if (!delivery) continue;

      try {
        const outcome = await handleReceipt(delivery, receipts[ticketId], now);
        if (outcome === "accepted") result.providerAccepted += 1;
        if (outcome === "failed") result.failed += 1;
        if (outcome === "rescheduled") result.rescheduled += 1;
      } catch (error) {
        logPersistenceError("receipt", delivery.id, error);
      }
    }
  }

  return result;
}

export async function runPushNotificationWorkerOnce(
  transport: ExpoPushTransport = expoPushTransport,
  now = new Date(),
) {
  const sendResult = await processPendingPushDeliveries(transport, now);
  const receiptResult = await processPushReceipts(transport, now);

  return mergeResults(sendResult, receiptResult);
}

let workerTimer: ReturnType<typeof setInterval> | undefined;
let workerIsRunning = false;

async function runScheduledWorker() {
  if (workerIsRunning) return;

  workerIsRunning = true;

  try {
    const result = await runPushNotificationWorkerOnce();

    if (result.claimed > 0) {
      console.log("[PushNotifications] Lote processado", result);
    }
  } catch (error) {
    reportWorkerError("push-notifications", error);

    console.error("[PushNotifications] Falha no worker", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  } finally {
    workerIsRunning = false;
  }
}

export function startPushNotificationWorker() {
  if (
    env.NODE_ENV === "test" ||
    !env.PUSH_NOTIFICATIONS_ENABLED ||
    workerTimer
  ) {
    return;
  }

  console.log("[PushNotifications] Worker iniciado", {
    intervalSeconds: PUSH_WORKER_INTERVAL_MS / 1000,
  });

  void runScheduledWorker();
  workerTimer = setInterval(() => {
    void runScheduledWorker();
  }, PUSH_WORKER_INTERVAL_MS);
  workerTimer.unref();
}

export const pushNotificationWorkerConstants = {
  MAX_RECEIPT_ATTEMPTS,
  MAX_SEND_ATTEMPTS,
  PUSH_LEASE_MS,
  PUSH_TTL_MS,
  PUSH_TTL_SECONDS,
  RECEIPT_INITIAL_DELAY_MS,
};
