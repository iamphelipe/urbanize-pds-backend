import "./loadTestEnv";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  NotificationType,
  Prisma,
  PushDeliveryStatus,
  PushPlatform,
  UserRole,
} from "@prisma/client";

import { prisma } from "../src/lib/prisma";
import type {
  ExpoPushMessage,
  ExpoPushReceipt,
  ExpoPushTicket,
  ExpoPushTransport,
} from "../src/services/expoPushService";
import {
  createNotification,
  createNotificationsForUsers,
} from "../src/services/notificationService";
import {
  processPendingPushDeliveries,
  processPushReceipts,
  pushNotificationWorkerConstants,
} from "../src/workers/pushNotificationWorker";

const runId = randomUUID();
const cpfPrefix = (BigInt(`0x${runId.replace(/-/g, "")}`) % 1_000_000_000n)
  .toString()
  .padStart(9, "0");
let cpfSequence = 0;

const fixtureUserIds: string[] = [];
let userAId = "";
let userBId = "";

class FakeExpoTransport implements ExpoPushTransport {
  sentMessages: ExpoPushMessage[] = [];
  requestedReceiptIds: string[] = [];
  sendError = false;
  receiptError = false;
  sendHook?: () => Promise<void>;
  receiptHook?: () => Promise<void>;
  ticketFactory?: (
    messages: ExpoPushMessage[],
  ) => ExpoPushTicket[];
  receiptFactory?: (
    receiptIds: string[],
  ) => Record<string, ExpoPushReceipt>;
  private ticketSequence = 0;

  isExpoPushToken(token: unknown) {
    return (
      typeof token === "string" &&
      /^(?:ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]+\]$/.test(token)
    );
  }

  chunkPushNotifications(messages: ExpoPushMessage[]) {
    const chunks: ExpoPushMessage[][] = [];
    for (let index = 0; index < messages.length; index += 100) {
      chunks.push(messages.slice(index, index + 100));
    }
    return chunks;
  }

  async sendPushNotificationsAsync(messages: ExpoPushMessage[]) {
    this.sentMessages.push(...messages);
    await this.sendHook?.();
    if (this.sendError) throw new Error("fake transport failure");

    if (this.ticketFactory) return this.ticketFactory(messages);

    return messages.map(() => {
      this.ticketSequence += 1;
      return {
        status: "ok" as const,
        id: `ticket-${runId}-${this.ticketSequence}`,
      };
    });
  }

  chunkPushNotificationReceiptIds(receiptIds: string[]) {
    const chunks: string[][] = [];
    for (let index = 0; index < receiptIds.length; index += 300) {
      chunks.push(receiptIds.slice(index, index + 300));
    }
    return chunks;
  }

  async getPushNotificationReceiptsAsync(receiptIds: string[]) {
    this.requestedReceiptIds.push(...receiptIds);
    await this.receiptHook?.();
    if (this.receiptError) throw new Error("fake receipt failure");

    return this.receiptFactory?.(receiptIds) ?? {};
  }
}

function uniqueCpf() {
  const sequence = cpfSequence.toString().padStart(2, "0");
  cpfSequence += 1;
  return `${cpfPrefix}${sequence}`;
}

function tokenValue(label: string) {
  return `ExpoPushToken[${runId}-${label}]`;
}

async function createUser(label: string) {
  const user = await prisma.user.create({
    data: {
      name: `Push Delivery ${label}`,
      email: `push-delivery.${label}.${runId}@test.local`,
      cpf: uniqueCpf(),
      role: UserRole.CITIZEN,
      isActive: true,
      emailVerifiedAt: new Date(),
    },
  });
  fixtureUserIds.push(user.id);
  return user;
}

async function createPushToken(
  userId: string,
  label: string,
  isActive = true,
  expoPushToken = tokenValue(label),
) {
  return prisma.pushToken.create({
    data: {
      userId,
      expoPushToken,
      platform: PushPlatform.IOS,
      isActive,
    },
  });
}

async function createTestNotification(
  userId: string,
  label: string,
  data?: Prisma.InputJsonObject,
) {
  const notification = await createNotification({
    userId,
    type: NotificationType.SERVICE_REQUEST_CREATED,
    title: `Título ${label}`,
    message: `Mensagem ${label}`,
    data,
  });

  assert.ok(notification);
  return notification;
}

async function createPendingDelivery(options: {
  label: string;
  userId?: string;
  isActive?: boolean;
  expoPushToken?: string;
  data?: Prisma.InputJsonObject;
}) {
  const userId = options.userId ?? userAId;
  const pushToken = await createPushToken(
    userId,
    options.label,
    options.isActive ?? true,
    options.expoPushToken,
  );
  const notification = await createTestNotification(
    userId,
    options.label,
    options.data,
  );
  const createdDelivery = await prisma.pushDelivery.findUniqueOrThrow({
    where: {
      notificationId_pushTokenId: {
        notificationId: notification.id,
        pushTokenId: pushToken.id,
      },
    },
  });
  const delivery = await prisma.pushDelivery.update({
    where: { id: createdDelivery.id },
    data: { nextAttemptAt: new Date(0) },
  });

  return { delivery, notification, pushToken };
}

async function setCreatedAtForDelivery(
  deliveryId: string,
  notificationId: string,
  deliveryCreatedAt: Date,
  notificationCreatedAt = deliveryCreatedAt,
) {
  await Promise.all([
    prisma.pushDelivery.update({
      where: { id: deliveryId },
      data: { createdAt: deliveryCreatedAt },
    }),
    prisma.notification.update({
      where: { id: notificationId },
      data: { createdAt: notificationCreatedAt },
    }),
  ]);
}

async function createPendingDeliveryBatch(label: string, count = 3) {
  const pushTokens = [];

  for (let index = 0; index < count; index += 1) {
    pushTokens.push(await createPushToken(userAId, `${label}-${index}`));
  }

  const notification = await createTestNotification(userAId, label);
  const createdDeliveries = await prisma.pushDelivery.findMany({
    where: { notificationId: notification.id },
    include: { pushToken: true },
    orderBy: { id: "asc" },
  });
  assert.equal(createdDeliveries.length, count);

  const deliveries = [];
  for (let index = 0; index < createdDeliveries.length; index += 1) {
    deliveries.push(
      await prisma.pushDelivery.update({
        where: { id: createdDeliveries[index].id },
        data: { nextAttemptAt: new Date(index) },
        include: { pushToken: true },
      }),
    );
  }

  return { deliveries, notification, pushTokens };
}

async function createTicketedDeliveryBatch(label: string, count = 3) {
  const fixture = await createPendingDeliveryBatch(label, count);
  const now = new Date();
  const deliveries = [];

  for (let index = 0; index < fixture.deliveries.length; index += 1) {
    const ticketId = `receipt-${runId}-${label}-${index}`;
    deliveries.push(
      await prisma.pushDelivery.update({
        where: { id: fixture.deliveries[index].id },
        data: {
          status: PushDeliveryStatus.TICKETED,
          ticketId,
          ticketedAt: new Date(now.getTime() - 20 * 60 * 1000),
          receiptCheckAt: new Date(now.getTime() - (count - index) * 1000),
        },
      }),
    );
  }

  return { ...fixture, deliveries, now };
}

async function createTicketedDelivery(label: string) {
  const fixture = await createPendingDelivery({ label });
  const now = new Date();
  const ticketId = `receipt-${runId}-${label}`;
  const delivery = await prisma.pushDelivery.update({
    where: { id: fixture.delivery.id },
    data: {
      status: PushDeliveryStatus.TICKETED,
      ticketId,
      ticketedAt: new Date(now.getTime() - 20 * 60 * 1000),
      receiptCheckAt: new Date(now.getTime() - 1000),
    },
  });

  return { ...fixture, delivery, ticketId, now };
}

async function removeNotification(notificationId: string) {
  await prisma.notification.delete({ where: { id: notificationId } });
}

before(async () => {
  const [userA, userB] = await Promise.all([
    createUser("a"),
    createUser("b"),
  ]);
  userAId = userA.id;
  userBId = userB.id;
});

beforeEach(async () => {
  if (fixtureUserIds.length === 0) return;

  await prisma.pushToken.updateMany({
    where: { userId: { in: fixtureUserIds } },
    data: { isActive: false },
  });
});

after(async () => {
  const cleanupErrors: Error[] = [];
  const attempt = async (label: string, operation: () => Promise<unknown>) => {
    try {
      await operation();
    } catch (error) {
      cleanupErrors.push(
        new Error(
          `Falha ao ${label}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }
  };

  try {
    if (fixtureUserIds.length > 0) {
      await attempt("remover deliveries", () =>
        prisma.pushDelivery.deleteMany({
          where: { userId: { in: fixtureUserIds } },
        }),
      );
      await attempt("remover notificações", () =>
        prisma.notification.deleteMany({
          where: { userId: { in: fixtureUserIds } },
        }),
      );
      await attempt("remover push tokens", () =>
        prisma.pushToken.deleteMany({
          where: { userId: { in: fixtureUserIds } },
        }),
      );
      await attempt("remover usuários", () =>
        prisma.user.deleteMany({
          where: { id: { in: fixtureUserIds } },
        }),
      );
    }

    await attempt("confirmar ausência dos fixtures", async () => {
      const [deliveries, notifications, pushTokens, users] = await Promise.all([
        prisma.pushDelivery.count({
          where: { userId: { in: fixtureUserIds } },
        }),
        prisma.notification.count({
          where: { userId: { in: fixtureUserIds } },
        }),
        prisma.pushToken.count({
          where: { userId: { in: fixtureUserIds } },
        }),
        prisma.user.count({
          where: { id: { in: fixtureUserIds } },
        }),
      ]);

      if (deliveries + notifications + pushTokens + users > 0) {
        throw new Error(
          `Fixtures remanescentes: ${JSON.stringify({
            deliveries,
            notifications,
            pushTokens,
            users,
          })}`,
        );
      }
    });
  } finally {
    await attempt("desconectar Prisma", () => prisma.$disconnect());
  }

  if (cleanupErrors.length > 0) {
    throw new Error(
      [
        "Falha ao limpar fixtures de push delivery:",
        ...cleanupErrors.map((error) => `- ${error.message}`),
      ].join("\n"),
    );
  }
});

describe("push delivery outbox", { concurrency: false }, () => {
  it("não cria delivery para usuário sem PushToken", async () => {
    const notification = await createTestNotification(userAId, "sem-token");
    assert.equal(
      await prisma.pushDelivery.count({
        where: { notificationId: notification.id },
      }),
      0,
    );
    await removeNotification(notification.id);
  });

  it("cria PushDelivery PENDING para token ativo", async () => {
    const fixture = await createPendingDelivery({ label: "ativo" });
    assert.equal(fixture.delivery.status, PushDeliveryStatus.PENDING);
    assert.equal(fixture.delivery.userId, userAId);
    await removeNotification(fixture.notification.id);
  });

  it("cria duas deliveries para dois tokens ativos", async () => {
    const first = await createPushToken(userAId, "dois-a");
    const second = await createPushToken(userAId, "dois-b");
    const notification = await createTestNotification(userAId, "dois");
    const deliveries = await prisma.pushDelivery.findMany({
      where: { notificationId: notification.id },
    });

    assert.equal(deliveries.length, 2);
    assert.deepEqual(
      new Set(deliveries.map((delivery) => delivery.pushTokenId)),
      new Set([first.id, second.id]),
    );
    await removeNotification(notification.id);
  });

  it("não cria delivery para token inativo", async () => {
    await createPushToken(userAId, "inativo-outbox", false);
    const notification = await createTestNotification(userAId, "inativo-outbox");
    assert.equal(
      await prisma.pushDelivery.count({
        where: { notificationId: notification.id },
      }),
      0,
    );
    await removeNotification(notification.id);
  });

  it("associa cada fan-out à Notification e ao usuário corretos", async () => {
    const tokenA = await createPushToken(userAId, "fanout-a");
    const tokenB = await createPushToken(userBId, "fanout-b");
    const count = await createNotificationsForUsers({
      userIds: [userAId, userBId, userAId],
      type: NotificationType.SERVICE_REQUEST_ROUTED,
      title: `Fan-out ${runId}`,
      message: "Fan-out seguro",
    });
    const notifications = await prisma.notification.findMany({
      where: { title: `Fan-out ${runId}` },
      include: { pushDeliveries: true },
    });

    assert.equal(count, 2);
    assert.equal(notifications.length, 2);
    for (const notification of notifications) {
      assert.equal(notification.pushDeliveries.length, 1);
      const delivery = notification.pushDeliveries[0];
      assert.equal(delivery.userId, notification.userId);
      assert.equal(
        delivery.pushTokenId,
        notification.userId === userAId ? tokenA.id : tokenB.id,
      );
    }
    await prisma.notification.deleteMany({
      where: { id: { in: notifications.map((item) => item.id) } },
    });
  });

  it("rollback da transaction não deixa Notification nem delivery", async () => {
    await createPushToken(userAId, "rollback");
    const title = `Rollback ${runId}`;

    await assert.rejects(
      prisma.$transaction(async (transaction) => {
        await createNotification(
          {
            userId: userAId,
            type: NotificationType.SERVICE_REQUEST_CREATED,
            title,
            message: "Deve sofrer rollback",
          },
          transaction,
        );
        throw new Error("rollback intencional");
      }),
      /rollback intencional/,
    );

    assert.equal(await prisma.notification.count({ where: { title } }), 0);
    assert.equal(
      await prisma.pushDelivery.count({
        where: { notification: { title } },
      }),
      0,
    );
  });

  it("unique notificationId + pushTokenId impede duplicidade", async () => {
    const fixture = await createPendingDelivery({ label: "unique" });
    await assert.rejects(
      prisma.pushDelivery.create({
        data: {
          notificationId: fixture.notification.id,
          pushTokenId: fixture.pushToken.id,
          userId: userAId,
        },
      }),
    );
    assert.equal(
      await prisma.pushDelivery.count({
        where: {
          notificationId: fixture.notification.id,
          pushTokenId: fixture.pushToken.id,
        },
      }),
      1,
    );
    await removeNotification(fixture.notification.id);
  });
});

describe("envio de push", { concurrency: false }, () => {
  it("envia uma delivery pendente válida", async () => {
    const fixture = await createPendingDelivery({ label: "send-valid" });
    const fake = new FakeExpoTransport();
    const result = await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(result.sent, 1);
    assert.equal(fake.sentMessages.length, 1);
    assert.equal(delivery.attemptCount, 1);
    await removeNotification(fixture.notification.id);
  });

  it("usa TTL máximo para delivery recém-criada", async () => {
    const fixture = await createPendingDelivery({ label: "ttl-fresh" });
    const now = new Date();
    await setCreatedAtForDelivery(
      fixture.delivery.id,
      fixture.notification.id,
      now,
    );
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake, now);

    assert.equal(
      fake.sentMessages[0]?.ttl,
      pushNotificationWorkerConstants.PUSH_TTL_SECONDS,
    );
    await removeNotification(fixture.notification.id);
  });

  it("usa o createdAt mais antigo para calcular o TTL restante", async () => {
    const fixture = await createPendingDelivery({ label: "ttl-remaining" });
    const now = new Date();
    const notificationCreatedAt = new Date(
      now.getTime() - 23 * 60 * 60 * 1000,
    );
    const deliveryCreatedAt = new Date(now.getTime() - 60 * 60 * 1000);
    await setCreatedAtForDelivery(
      fixture.delivery.id,
      fixture.notification.id,
      deliveryCreatedAt,
      notificationCreatedAt,
    );
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake, now);

    assert.equal(fake.sentMessages[0]?.ttl, 60 * 60);
    await removeNotification(fixture.notification.id);
  });

  it("não reinicia o TTL em retry próximo da expiração", async () => {
    const fixture = await createPendingDelivery({ label: "ttl-retry" });
    const now = new Date();
    const createdAt = new Date(
      now.getTime() - pushNotificationWorkerConstants.PUSH_TTL_MS + 60_000,
    );
    await setCreatedAtForDelivery(
      fixture.delivery.id,
      fixture.notification.id,
      createdAt,
    );
    const firstFake = new FakeExpoTransport();
    firstFake.sendError = true;
    await processPendingPushDeliveries(firstFake, now);

    assert.equal(firstFake.sentMessages[0]?.ttl, 60);

    const retryAt = new Date(now.getTime() + 60_000);
    const secondFake = new FakeExpoTransport();
    await processPendingPushDeliveries(secondFake, retryAt);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(secondFake.sentMessages.length, 0);
    assert.equal(delivery.status, PushDeliveryStatus.SKIPPED);
    assert.equal(delivery.attemptCount, 1);
    await removeNotification(fixture.notification.id);
  });

  it("inclui notificationId no payload", async () => {
    const fixture = await createPendingDelivery({ label: "payload-id" });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);

    assert.deepEqual(fake.sentMessages[0]?.data, {
      notificationId: fixture.notification.id,
    });
    await removeNotification(fixture.notification.id);
  });

  it("inclui serviceRequestId string não vazia", async () => {
    const serviceRequestId = randomUUID();
    const fixture = await createPendingDelivery({
      label: "payload-service-request",
      data: { serviceRequestId },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);

    assert.deepEqual(fake.sentMessages[0]?.data, {
      notificationId: fixture.notification.id,
      serviceRequestId,
    });
    await removeNotification(fixture.notification.id);
  });

  it("não copia dados arbitrários da Notification", async () => {
    const fixture = await createPendingDelivery({
      label: "payload-sanitized",
      data: {
        serviceRequestId: "",
        userId: userAId,
        municipalityId: randomUUID(),
        personalData: { cpf: "00000000000" },
      },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);

    assert.deepEqual(fake.sentMessages[0]?.data, {
      notificationId: fixture.notification.id,
    });
    assert.equal("badge" in (fake.sentMessages[0] ?? {}), false);
    await removeNotification(fixture.notification.id);
  });

  it("omite URL usada como serviceRequestId", async () => {
    const fixture = await createPendingDelivery({
      label: "payload-url",
      data: { serviceRequestId: "https://example.test/request/1" },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);

    assert.deepEqual(fake.sentMessages[0]?.data, {
      notificationId: fixture.notification.id,
    });
    await removeNotification(fixture.notification.id);
  });

  it("omite objeto usado como serviceRequestId", async () => {
    const fixture = await createPendingDelivery({
      label: "payload-object",
      data: { serviceRequestId: { route: "/requests/1" } },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);

    assert.deepEqual(fake.sentMessages[0]?.data, {
      notificationId: fixture.notification.id,
    });
    await removeNotification(fixture.notification.id);
  });

  it("omite número usado como serviceRequestId", async () => {
    const fixture = await createPendingDelivery({
      label: "payload-number",
      data: { serviceRequestId: 123 },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);

    assert.deepEqual(fake.sentMessages[0]?.data, {
      notificationId: fixture.notification.id,
    });
    await removeNotification(fixture.notification.id);
  });

  it("marca SKIPPED quando ownership mudou antes do envio", async () => {
    const fixture = await createPendingDelivery({ label: "ownership-skip" });
    await prisma.pushToken.update({
      where: { id: fixture.pushToken.id },
      data: { userId: userBId },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(fake.sentMessages.length, 0);
    assert.equal(delivery.status, PushDeliveryStatus.SKIPPED);
    assert.equal(delivery.lastErrorCode, "PUSH_TOKEN_OWNERSHIP_CHANGED");
    await removeNotification(fixture.notification.id);
  });

  it("marca SKIPPED quando token ficou inativo", async () => {
    const fixture = await createPendingDelivery({ label: "inactive-skip" });
    await prisma.pushToken.update({
      where: { id: fixture.pushToken.id },
      data: { isActive: false },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(fake.sentMessages.length, 0);
    assert.equal(delivery.status, PushDeliveryStatus.SKIPPED);
    assert.equal(delivery.lastErrorCode, "PUSH_TOKEN_INACTIVE");
    await removeNotification(fixture.notification.id);
  });

  it("marca SKIPPED delivery com mais de 24 horas", async () => {
    const fixture = await createPendingDelivery({ label: "expired" });
    const now = new Date();
    const expiredAt = new Date(
      now.getTime() - pushNotificationWorkerConstants.PUSH_TTL_MS - 1000,
    );
    await prisma.pushDelivery.update({
      where: { id: fixture.delivery.id },
      data: { createdAt: expiredAt },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake, now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(fake.sentMessages.length, 0);
    assert.equal(delivery.status, PushDeliveryStatus.SKIPPED);
    assert.equal(delivery.lastErrorCode, "PUSH_EXPIRED");
    await removeNotification(fixture.notification.id);
  });

  it("não envia token incompatível com Expo", async () => {
    const fixture = await createPendingDelivery({
      label: "invalid-expo-token",
      expoPushToken: `invalid-${runId}`,
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);
    const [delivery, token] = await Promise.all([
      prisma.pushDelivery.findUniqueOrThrow({ where: { id: fixture.delivery.id } }),
      prisma.pushToken.findUniqueOrThrow({ where: { id: fixture.pushToken.id } }),
    ]);

    assert.equal(fake.sentMessages.length, 0);
    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(token.isActive, false);
    await removeNotification(fixture.notification.id);
  });

  it("ticket ok muda status para TICKETED sem afirmar entrega", async () => {
    const fixture = await createPendingDelivery({ label: "ticket-ok" });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.TICKETED);
    assert.ok(delivery.ticketId);
    assert.ok(delivery.ticketedAt);
    assert.ok(delivery.receiptCheckAt);
    await removeNotification(fixture.notification.id);
  });

  it("ticket DeviceNotRegistered falha e desativa token próprio", async () => {
    const fixture = await createPendingDelivery({ label: "ticket-dnr" });
    const fake = new FakeExpoTransport();
    fake.ticketFactory = (messages) =>
      messages.map(() => ({
        status: "error",
        message: "Device is not registered",
        details: { error: "DeviceNotRegistered" },
      }));
    await processPendingPushDeliveries(fake);
    const [delivery, token] = await Promise.all([
      prisma.pushDelivery.findUniqueOrThrow({ where: { id: fixture.delivery.id } }),
      prisma.pushToken.findUniqueOrThrow({ where: { id: fixture.pushToken.id } }),
    ]);

    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(token.isActive, false);
    await removeNotification(fixture.notification.id);
  });

  it("ticket DeviceNotRegistered não desativa token transferido", async () => {
    const fixture = await createPendingDelivery({ label: "ticket-dnr-transfer" });
    const fake = new FakeExpoTransport();
    fake.sendHook = async () => {
      await prisma.pushToken.update({
        where: { id: fixture.pushToken.id },
        data: { userId: userBId },
      });
    };
    fake.ticketFactory = (messages) =>
      messages.map(() => ({
        status: "error",
        message: "Device is not registered",
        details: { error: "DeviceNotRegistered" },
      }));
    await processPendingPushDeliveries(fake);
    const token = await prisma.pushToken.findUniqueOrThrow({
      where: { id: fixture.pushToken.id },
    });

    assert.equal(token.userId, userBId);
    assert.equal(token.isActive, true);
    await removeNotification(fixture.notification.id);
  });

  it("falha de transporte volta para PENDING com backoff", async () => {
    const fixture = await createPendingDelivery({ label: "transport-retry" });
    const now = new Date();
    const fake = new FakeExpoTransport();
    fake.sendError = true;
    await processPendingPushDeliveries(fake, now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.PENDING);
    assert.equal(delivery.attemptCount, 1);
    assert.ok(delivery.nextAttemptAt.getTime() >= now.getTime() + 60_000);
    assert.equal(delivery.lockedUntil, null);
    await removeNotification(fixture.notification.id);
  });

  it("máximo de tentativas termina em FAILED", async () => {
    const fixture = await createPendingDelivery({ label: "transport-limit" });
    await prisma.pushDelivery.update({
      where: { id: fixture.delivery.id },
      data: {
        attemptCount: pushNotificationWorkerConstants.MAX_SEND_ATTEMPTS - 1,
      },
    });
    const fake = new FakeExpoTransport();
    fake.sendError = true;
    await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(
      delivery.attemptCount,
      pushNotificationWorkerConstants.MAX_SEND_ATTEMPTS,
    );
    assert.ok(delivery.completedAt);
    await removeNotification(fixture.notification.id);
  });

  it("recupera PROCESSING com lease expirada", async () => {
    const fixture = await createPendingDelivery({ label: "expired-lease" });
    await prisma.pushDelivery.update({
      where: { id: fixture.delivery.id },
      data: {
        status: PushDeliveryStatus.PROCESSING,
        attemptCount: 1,
        lockedUntil: new Date(Date.now() - 1000),
      },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(fake.sentMessages.length, 1);
    assert.equal(delivery.status, PushDeliveryStatus.TICKETED);
    assert.equal(delivery.attemptCount, 2);
    await removeNotification(fixture.notification.id);
  });

  it("finaliza lease expirada quando a última tentativa já foi iniciada", async () => {
    const fixture = await createPendingDelivery({ label: "last-attempt-crash" });
    await prisma.pushDelivery.update({
      where: { id: fixture.delivery.id },
      data: {
        status: PushDeliveryStatus.PROCESSING,
        attemptCount: pushNotificationWorkerConstants.MAX_SEND_ATTEMPTS,
        lockedUntil: new Date(Date.now() - 1000),
      },
    });
    const fake = new FakeExpoTransport();
    await processPendingPushDeliveries(fake);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(fake.sentMessages.length, 0);
    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(delivery.lastErrorCode, "MAX_SEND_ATTEMPTS_REACHED");
    assert.equal(
      delivery.attemptCount,
      pushNotificationWorkerConstants.MAX_SEND_ATTEMPTS,
    );
    await removeNotification(fixture.notification.id);
  });

  it("workers concorrentes contabilizam somente o claim vencedor", async () => {
    const fixture = await createPendingDelivery({ label: "concurrent-claim" });
    await prisma.pushDelivery.update({
      where: { id: fixture.delivery.id },
      data: {
        attemptCount: pushNotificationWorkerConstants.MAX_SEND_ATTEMPTS - 1,
      },
    });
    const firstFake = new FakeExpoTransport();
    const secondFake = new FakeExpoTransport();
    firstFake.sendError = true;
    secondFake.sendError = true;

    await Promise.all([
      processPendingPushDeliveries(firstFake),
      processPendingPushDeliveries(secondFake),
    ]);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(
      firstFake.sentMessages.length + secondFake.sentMessages.length,
      1,
    );
    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(
      delivery.attemptCount,
      pushNotificationWorkerConstants.MAX_SEND_ATTEMPTS,
    );
    await removeNotification(fixture.notification.id);
  });

  it("isola falha ao persistir um ticket e preserva os seguintes", async () => {
    const fixture = await createPendingDeliveryBatch("ticket-persistence");
    const [first, second, third] = fixture.deliveries;
    const ticketIds = [
      `ticket-${runId}-batch-0`,
      `ticket-${runId}-batch-1`,
      `ticket-${runId}-batch-2`,
    ];
    const fake = new FakeExpoTransport();
    fake.ticketFactory = (messages) =>
      messages.map((_, index) => ({
        status: "ok" as const,
        id: ticketIds[index],
      }));

    const originalUpdateMany = prisma.pushDelivery.updateMany;
    let injectedFailures = 0;
    (prisma.pushDelivery as any).updateMany = async (
      args: Prisma.PushDeliveryUpdateManyArgs,
    ) => {
      if (
        injectedFailures === 0 &&
        args.where?.id === first.id &&
        args.data?.status === PushDeliveryStatus.TICKETED
      ) {
        injectedFailures += 1;
        throw new Error("Falha sintética no primeiro ticket");
      }

      return originalUpdateMany(args);
    };

    let result;
    try {
      result = await processPendingPushDeliveries(fake);
    } finally {
      (prisma.pushDelivery as any).updateMany = originalUpdateMany;
    }

    const deliveries = await prisma.pushDelivery.findMany({
      where: { id: { in: [first.id, second.id, third.id] } },
    });
    const byId = new Map(deliveries.map((delivery) => [delivery.id, delivery]));

    assert.equal(injectedFailures, 1);
    assert.equal(fake.sentMessages.length, 3);
    assert.equal(result.ticketed, 2);
    assert.equal(result.rescheduled, 0);
    assert.equal(byId.get(first.id)?.status, PushDeliveryStatus.PROCESSING);
    assert.equal(byId.get(first.id)?.attemptCount, 1);
    assert.equal(byId.get(second.id)?.status, PushDeliveryStatus.TICKETED);
    assert.equal(byId.get(second.id)?.ticketId, ticketIds[1]);
    assert.equal(byId.get(third.id)?.status, PushDeliveryStatus.TICKETED);
    assert.equal(byId.get(third.id)?.ticketId, ticketIds[2]);
    await removeNotification(fixture.notification.id);
  });
});

describe("receipts de push", { concurrency: false }, () => {
  it("receipt ok muda status para PROVIDER_ACCEPTED", async () => {
    const fixture = await createTicketedDelivery("receipt-ok");
    const fake = new FakeExpoTransport();
    fake.receiptFactory = (ids) =>
      Object.fromEntries(ids.map((id) => [id, { status: "ok" as const }]));
    await processPushReceipts(fake, fixture.now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.PROVIDER_ACCEPTED);
    assert.ok(delivery.completedAt);
    await removeNotification(fixture.notification.id);
  });

  it("receipt DeviceNotRegistered falha e desativa token correto", async () => {
    const fixture = await createTicketedDelivery("receipt-dnr");
    const fake = new FakeExpoTransport();
    fake.receiptFactory = (ids) =>
      Object.fromEntries(
        ids.map((id) => [
          id,
          {
            status: "error" as const,
            message: "Device is not registered",
            details: { error: "DeviceNotRegistered" as const },
          },
        ]),
      );
    await processPushReceipts(fake, fixture.now);
    const [delivery, token] = await Promise.all([
      prisma.pushDelivery.findUniqueOrThrow({ where: { id: fixture.delivery.id } }),
      prisma.pushToken.findUniqueOrThrow({ where: { id: fixture.pushToken.id } }),
    ]);

    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(token.isActive, false);
    await removeNotification(fixture.notification.id);
  });

  it("receipt DeviceNotRegistered não desativa token transferido", async () => {
    const fixture = await createTicketedDelivery("receipt-dnr-transfer");
    const fake = new FakeExpoTransport();
    fake.receiptHook = async () => {
      await prisma.pushToken.update({
        where: { id: fixture.pushToken.id },
        data: { userId: userBId },
      });
    };
    fake.receiptFactory = (ids) =>
      Object.fromEntries(
        ids.map((id) => [
          id,
          {
            status: "error" as const,
            message: "Device is not registered",
            details: { error: "DeviceNotRegistered" as const },
          },
        ]),
      );
    await processPushReceipts(fake, fixture.now);
    const token = await prisma.pushToken.findUniqueOrThrow({
      where: { id: fixture.pushToken.id },
    });

    assert.equal(token.userId, userBId);
    assert.equal(token.isActive, true);
    await removeNotification(fixture.notification.id);
  });

  it("receipt ausente é reagendado", async () => {
    const fixture = await createTicketedDelivery("receipt-missing");
    const fake = new FakeExpoTransport();
    await processPushReceipts(fake, fixture.now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.TICKETED);
    assert.equal(delivery.receiptAttempts, 1);
    assert.ok(delivery.receiptCheckAt && delivery.receiptCheckAt > fixture.now);
    assert.equal(delivery.lockedUntil, null);
    await removeNotification(fixture.notification.id);
  });

  it("falha de transporte de receipts mantém retry e backoff", async () => {
    const fixture = await createTicketedDelivery("receipt-transport-error");
    const fake = new FakeExpoTransport();
    fake.receiptError = true;
    const result = await processPushReceipts(fake, fixture.now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(result.rescheduled, 1);
    assert.equal(delivery.status, PushDeliveryStatus.TICKETED);
    assert.equal(delivery.receiptAttempts, 1);
    assert.equal(delivery.lastErrorCode, "EXPO_RECEIPT_TRANSPORT_ERROR");
    assert.ok(delivery.receiptCheckAt && delivery.receiptCheckAt > fixture.now);
    assert.equal(delivery.lockedUntil, null);
    await removeNotification(fixture.notification.id);
  });

  it("receipt ausente além do limite termina em FAILED", async () => {
    const fixture = await createTicketedDelivery("receipt-limit");
    await prisma.pushDelivery.update({
      where: { id: fixture.delivery.id },
      data: {
        receiptAttempts:
          pushNotificationWorkerConstants.MAX_RECEIPT_ATTEMPTS - 1,
      },
    });
    const fake = new FakeExpoTransport();
    await processPushReceipts(fake, fixture.now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(delivery.lastErrorCode, "RECEIPT_NOT_AVAILABLE");
    await removeNotification(fixture.notification.id);
  });

  it("outro receipt error termina em FAILED com mensagem sanitizada", async () => {
    const fixture = await createTicketedDelivery("receipt-error");
    const fake = new FakeExpoTransport();
    fake.receiptFactory = (ids) =>
      Object.fromEntries(
        ids.map((id) => [
          id,
          {
            status: "error" as const,
            message: `${tokenValue("sensitive")} rejected`,
            details: { error: "MessageTooBig" as const },
          },
        ]),
      );
    await processPushReceipts(fake, fixture.now);
    const delivery = await prisma.pushDelivery.findUniqueOrThrow({
      where: { id: fixture.delivery.id },
    });

    assert.equal(delivery.status, PushDeliveryStatus.FAILED);
    assert.equal(delivery.lastErrorCode, "MessageTooBig");
    assert.equal(delivery.lastErrorMessage?.includes("ExpoPushToken"), false);
    await removeNotification(fixture.notification.id);
  });

  it("isola falha ao persistir um receipt e preserva os seguintes", async () => {
    const fixture = await createTicketedDeliveryBatch("receipt-persistence");
    const [first, second, third] = fixture.deliveries;
    const fake = new FakeExpoTransport();
    fake.receiptFactory = (ids) =>
      Object.fromEntries(ids.map((id) => [id, { status: "ok" as const }]));

    const originalUpdateMany = prisma.pushDelivery.updateMany;
    let injectedFailures = 0;
    (prisma.pushDelivery as any).updateMany = async (
      args: Prisma.PushDeliveryUpdateManyArgs,
    ) => {
      if (
        injectedFailures === 0 &&
        args.where?.id === first.id &&
        args.data?.status === PushDeliveryStatus.PROVIDER_ACCEPTED
      ) {
        injectedFailures += 1;
        throw new Error("Falha sintética no primeiro receipt");
      }

      return originalUpdateMany(args);
    };

    let result;
    try {
      result = await processPushReceipts(fake, fixture.now);
    } finally {
      (prisma.pushDelivery as any).updateMany = originalUpdateMany;
    }

    const deliveries = await prisma.pushDelivery.findMany({
      where: { id: { in: [first.id, second.id, third.id] } },
    });
    const byId = new Map(deliveries.map((delivery) => [delivery.id, delivery]));

    assert.equal(injectedFailures, 1);
    assert.deepEqual(new Set(fake.requestedReceiptIds), new Set(
      fixture.deliveries.map((delivery) => delivery.ticketId as string),
    ));
    assert.equal(result.providerAccepted, 2);
    assert.equal(result.rescheduled, 0);
    assert.equal(byId.get(first.id)?.status, PushDeliveryStatus.TICKETED);
    assert.ok(byId.get(first.id)?.lockedUntil);
    assert.equal(
      byId.get(second.id)?.status,
      PushDeliveryStatus.PROVIDER_ACCEPTED,
    );
    assert.equal(
      byId.get(third.id)?.status,
      PushDeliveryStatus.PROVIDER_ACCEPTED,
    );
    await removeNotification(fixture.notification.id);
  });

  it("usa exclusivamente o transporte fake nos testes", async () => {
    const fixture = await createTicketedDelivery("receipt-fake-only");
    const fake = new FakeExpoTransport();
    fake.receiptFactory = (ids) =>
      Object.fromEntries(ids.map((id) => [id, { status: "ok" as const }]));
    await processPushReceipts(fake, fixture.now);

    assert.deepEqual(fake.requestedReceiptIds, [fixture.ticketId]);
    await removeNotification(fixture.notification.id);
  });
});
