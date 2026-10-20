import "./loadTestEnv";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import {
  NotificationType,
  ServiceRequestPriority,
  ServiceRequestStatus,
  UserRole,
} from "@prisma/client";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import {
  assignExecutorsToServiceRequest,
  completeExecutorServiceRequestService,
  createServiceRequestWithMetadata,
  forwardServiceRequestToDepartment,
  rejectDepartmentCompletion,
  removeExecutorFromServiceRequest,
  returnServiceRequestToManager,
  updateServiceRequestPriority,
  updateServiceRequestStatus,
  validateDepartmentCompletion,
} from "../src/services/serviceRequestService";
import {
  createNotification,
  createNotificationsForUsers,
  getUnreadNotificationsCount,
  listMyNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from "../src/services/notificationService";
import { hashPassword } from "../src/utils/hash";
import { PrismaNotificationEmailRepository, runNotificationEmailWorkerOnce } from "../src/workers/notificationEmailWorker";

interface ApiResult {
  httpStatus: number;
  body: unknown;
}

interface TestUser {
  id: string;
  email: string;
  role: UserRole;
}

const runId = randomUUID();
const cpfRunPrefix = (BigInt(`0x${runId.replace(/-/g, "")}`) % 1_000_000_000n)
  .toString()
  .padStart(9, "0");
let cpfSequence = 0;

const fixtureIds = {
  municipalityIds: [] as string[],
  departmentIds: [] as string[],
  serviceCategoryIds: [] as string[],
  userIds: [] as string[],
  serviceRequestIds: [] as string[],
};

let server: Server | undefined;
let baseUrl = "";

let municipalityAId = "";
let municipalityBId = "";
const municipalityAName = `Município Notificações A ${runId}`;
const municipalityBName = `Município Notificações B ${runId}`;
let departmentAId = "";
let departmentBId = "";
let serviceCategoryAId = "";
let citizenA: TestUser;
let citizenB: TestUser;
let managerA: TestUser;
let departmentManagerA: TestUser;
let departmentManagerB: TestUser;
let executorA: TestUser;
let executorB: TestUser;

function uniqueEmail(label: string) {
  return `notificacoes.${label}.${runId}@test.local`;
}

function uniqueCpf() {
  const sequence = cpfSequence.toString().padStart(2, "0");
  cpfSequence += 1;

  return `${cpfRunPrefix}${sequence}`;
}

async function api(
  path: string,
  token: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => ({}));

  return {
    httpStatus: response.status,
    body,
  };
}

function objectBody(body: unknown) {
  assert.ok(body && typeof body === "object" && !Array.isArray(body));

  return body as Record<string, unknown>;
}

function signAccessToken(user: TestUser) {
  return jwt.sign(
    {
      id: user.id,
      role: user.role,
      sessionVersion: 0,
    },
    env.JWT_SECRET,
    {
      subject: user.id,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      algorithm: "HS256",
      expiresIn: "15m",
    },
  );
}

async function createUser(data: {
  name: string;
  email: string;
  cpf: string;
  role: UserRole;
  municipalityId?: string;
  departmentId?: string;
}): Promise<TestUser> {
  const password = await hashPassword("NotificacoesTeste@123");
  const user = await prisma.user.create({
    data: {
      ...data,
      password,
      isActive: true,
      emailVerifiedAt: data.role === UserRole.CITIZEN ? new Date() : null,
    },
    select: {
      id: true,
      email: true,
      role: true,
    },
  });

  fixtureIds.userIds.push(user.id);

  return user;
}

async function createRequest(data: {
  citizenId: string;
  municipalityId: string;
  departmentId?: string;
  status?: ServiceRequestStatus;
  priority?: ServiceRequestPriority;
}) {
  const serviceRequest = await prisma.serviceRequest.create({
    data: {
      description: `Solicitação de notificação ${randomUUID()}`,
      latitude: -16.6869,
      longitude: -49.2648,
      street: "Rua das Notificações",
      district: "Centro",
      city: "municipio notificacoes",
      state: "GO",
      citizenId: data.citizenId,
      municipalityId: data.municipalityId,
      departmentId: data.departmentId,
      status: data.status ?? ServiceRequestStatus.RECEIVED,
      priority: data.priority ?? ServiceRequestPriority.NORMAL,
    },
  });

  fixtureIds.serviceRequestIds.push(serviceRequest.id);

  return serviceRequest;
}

async function notificationCount(where: {
  userId: string;
  type?: NotificationType;
  serviceRequestId?: string;
}) {
  return prisma.notification.count({
    where: {
      userId: where.userId,
      type: where.type,
      ...(where.serviceRequestId
        ? {
            data: {
              path: ["serviceRequestId"],
              equals: where.serviceRequestId,
            },
          }
        : {}),
    },
  });
}

async function assertStatusNotification(data: {
  userId: string;
  serviceRequestId: string;
  oldStatus: ServiceRequestStatus;
  newStatus: ServiceRequestStatus;
  count?: number;
}) {
  const notifications = await prisma.notification.findMany({
    where: {
      userId: data.userId,
      type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
      data: {
        path: ["serviceRequestId"],
        equals: data.serviceRequestId,
      },
    },
    select: {
      data: true,
    },
  });

  assert.equal(notifications.length, data.count ?? 1);
  const matchingNotifications = notifications.filter((notification) => {
    if (
      !notification.data ||
      typeof notification.data !== "object" ||
      Array.isArray(notification.data)
    ) {
      return false;
    }

    const payload = notification.data as Record<string, unknown>;

    return (
      payload.serviceRequestId === data.serviceRequestId &&
      payload.oldStatus === data.oldStatus &&
      payload.newStatus === data.newStatus
    );
  });

  assert.equal(matchingNotifications.length, 1);
  assert.equal(await prisma.notificationEmailDelivery.count({ where: {
    serviceRequestId: data.serviceRequestId,
    notification: { type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED },
  } }), 0);
}

async function assertOtherMunicipalityNotNotified(serviceRequestId: string) {
  for (const user of [citizenB, departmentManagerB, executorB]) {
    assert.equal(
      await notificationCount({
        userId: user.id,
        serviceRequestId,
      }),
      0,
    );
  }
}

before(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => {
      resolve(candidate);
    });

    candidate.once("error", reject);
  });

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;

  const municipalityA = await prisma.municipality.create({
    data: {
      name: municipalityAName,
      state: "GO",
    },
  });
  municipalityAId = municipalityA.id;
  fixtureIds.municipalityIds.push(municipalityA.id);

  const municipalityB = await prisma.municipality.create({
    data: {
      name: municipalityBName,
      state: "SP",
    },
  });
  municipalityBId = municipalityB.id;
  fixtureIds.municipalityIds.push(municipalityB.id);

  const departmentA = await prisma.department.create({
    data: {
      name: `Secretaria Notificações A ${runId}`,
      municipalityId: municipalityAId,
    },
  });
  departmentAId = departmentA.id;
  fixtureIds.departmentIds.push(departmentA.id);

  const departmentB = await prisma.department.create({
    data: {
      name: `Secretaria Notificações B ${runId}`,
      municipalityId: municipalityBId,
    },
  });
  departmentBId = departmentB.id;
  fixtureIds.departmentIds.push(departmentB.id);

  const serviceCategoryA = await prisma.serviceCategory.create({
    data: {
      name: `Categoria Notificações A ${runId}`,
      normalizedName: `categoria notificacoes a ${runId}`,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
    },
  });
  serviceCategoryAId = serviceCategoryA.id;
  fixtureIds.serviceCategoryIds.push(serviceCategoryA.id);

  citizenA = await createUser({
    name: "Cidadão Notificações A",
    email: uniqueEmail("cidadao.a"),
    cpf: uniqueCpf(),
    role: UserRole.CITIZEN,
  });
  citizenB = await createUser({
    name: "Cidadão Notificações B",
    email: uniqueEmail("cidadao.b"),
    cpf: uniqueCpf(),
    role: UserRole.CITIZEN,
  });
  managerA = await createUser({
    name: "Gestor Notificações A",
    email: uniqueEmail("gestor.a"),
    cpf: uniqueCpf(),
    role: UserRole.MANAGER,
    municipalityId: municipalityAId,
  });
  departmentManagerA = await createUser({
    name: "Responsável Notificações A",
    email: uniqueEmail("responsavel.a"),
    cpf: uniqueCpf(),
    role: UserRole.DEPARTMENT_MANAGER,
    municipalityId: municipalityAId,
    departmentId: departmentAId,
  });
  departmentManagerB = await createUser({
    name: "Responsável Notificações B",
    email: uniqueEmail("responsavel.b"),
    cpf: uniqueCpf(),
    role: UserRole.DEPARTMENT_MANAGER,
    municipalityId: municipalityBId,
    departmentId: departmentBId,
  });
  executorA = await createUser({
    name: "Executor Notificações A",
    email: uniqueEmail("executor.a"),
    cpf: uniqueCpf(),
    role: UserRole.EXECUTOR,
    municipalityId: municipalityAId,
    departmentId: departmentAId,
  });
  executorB = await createUser({
    name: "Executor Notificações B",
    email: uniqueEmail("executor.b"),
    cpf: uniqueCpf(),
    role: UserRole.EXECUTOR,
    municipalityId: municipalityBId,
    departmentId: departmentBId,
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
    if (fixtureIds.serviceRequestIds.length > 0) {
      const serviceRequestFilter = {
        in: fixtureIds.serviceRequestIds,
      };

      await attempt("remover imagens de conclusões", () =>
        prisma.serviceRequestCompletionImage.deleteMany({
          where: {
            completion: {
              serviceRequestId: serviceRequestFilter,
            },
          },
        }),
      );
      await attempt("remover conclusões", () =>
        prisma.serviceRequestCompletion.deleteMany({
          where: { serviceRequestId: serviceRequestFilter },
        }),
      );
      await attempt("remover atribuições", () =>
        prisma.serviceRequestExecutor.deleteMany({
          where: { serviceRequestId: serviceRequestFilter },
        }),
      );
      await attempt("remover históricos", () =>
        prisma.serviceRequestHistory.deleteMany({
          where: { serviceRequestId: serviceRequestFilter },
        }),
      );
      await attempt("remover imagens das solicitações", () =>
        prisma.serviceRequestImage.deleteMany({
          where: { serviceRequestId: serviceRequestFilter },
        }),
      );
      await attempt("remover solicitações", () =>
        prisma.serviceRequest.deleteMany({
          where: { id: serviceRequestFilter },
        }),
      );
    }

    if (fixtureIds.userIds.length > 0) {
      await attempt("remover notificações", () =>
        prisma.notification.deleteMany({
          where: { userId: { in: fixtureIds.userIds } },
        }),
      );
      await attempt("remover usuários", () =>
        prisma.user.deleteMany({
          where: { id: { in: fixtureIds.userIds } },
        }),
      );
    }

    if (fixtureIds.serviceCategoryIds.length > 0) {
      await attempt("remover categorias", () =>
        prisma.serviceCategory.deleteMany({
          where: { id: { in: fixtureIds.serviceCategoryIds } },
        }),
      );
    }

    if (fixtureIds.departmentIds.length > 0) {
      await attempt("remover secretarias", () =>
        prisma.department.deleteMany({
          where: { id: { in: fixtureIds.departmentIds } },
        }),
      );
    }

    if (fixtureIds.municipalityIds.length > 0) {
      await attempt("remover municípios", () =>
        prisma.municipality.deleteMany({
          where: { id: { in: fixtureIds.municipalityIds } },
        }),
      );
    }

    await attempt("confirmar ausência dos fixtures", async () => {
      const [
        serviceRequests,
        users,
        serviceCategories,
        departments,
        municipalities,
      ] =
        await Promise.all([
          prisma.serviceRequest.count({
            where: { id: { in: fixtureIds.serviceRequestIds } },
          }),
          prisma.user.count({
            where: { id: { in: fixtureIds.userIds } },
          }),
          prisma.serviceCategory.count({
            where: { id: { in: fixtureIds.serviceCategoryIds } },
          }),
          prisma.department.count({
            where: { id: { in: fixtureIds.departmentIds } },
          }),
          prisma.municipality.count({
            where: { id: { in: fixtureIds.municipalityIds } },
          }),
        ]);

      if (
        serviceRequests +
          users +
          serviceCategories +
          departments +
          municipalities >
        0
      ) {
        throw new Error(
          `Fixtures remanescentes: ${JSON.stringify({
            serviceRequests,
            users,
            serviceCategories,
            departments,
            municipalities,
          })}`,
        );
      }
    });
  } catch (error) {
    cleanupErrors.push(
      new Error(
        `Falha inesperada no cleanup: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ),
    );
  } finally {
    if (server) {
      await attempt(
        "fechar servidor",
        () =>
          new Promise<void>((resolve, reject) => {
            server?.close((error) => {
              if (error) {
                reject(error);
                return;
              }

              resolve();
            });
          }),
      );
    }

    await attempt("desconectar Prisma", () => prisma.$disconnect());
  }

  if (cleanupErrors.length > 0) {
    throw new Error(
      [
        "Falha ao limpar fixtures de notificações:",
        ...cleanupErrors.map((error) => `- ${error.message}`),
      ].join("\n"),
    );
  }
});

describe("notificações", { concurrency: false }, () => {
  it("centraliza criação, listagem, contador e marcação de leitura", async () => {
    const created = await createNotification({
      userId: citizenA.id,
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: {
        serviceRequestId: randomUUID(),
      },
    });

    assert.ok(created);
    assert.equal(created.userId, citizenA.id);
    assert.equal(created.municipalityId, municipalityAId);
    assert.equal(created.readAt, null);

    const list = await listMyNotifications(citizenA.id, {
      page: 1,
      limit: 20,
      unreadOnly: true,
    });

    assert.ok(list.data.some((notification) => notification.id === created.id));
    assert.ok((await getUnreadNotificationsCount(citizenA.id)).count >= 1);

    const read = await markNotificationAsRead(created.id, citizenA.id);
    assert.ok(read.readAt);

    const bulk = await markAllNotificationsAsRead(citizenA.id);
    assert.equal(typeof bulk.count, "number");
    assert.equal((await getUnreadNotificationsCount(citizenA.id)).count, 0);
  });

  it("filtra destinatários inelegíveis e respeita o município da notificação", async () => {
    const inactiveUser = await createUser({
      name: "Executor Inativo Notificações A",
      email: uniqueEmail("executor.inativo.a"),
      cpf: uniqueCpf(),
      role: UserRole.EXECUTOR,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
    });
    await prisma.user.update({
      where: { id: inactiveUser.id },
      data: { isActive: false },
    });

    const crossTenant = await createNotification({
      userId: executorB.id,
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
      title: "Nova solicitação atribuída",
      message: "Uma solicitação foi atribuída a você.",
    });
    const inactive = await createNotification({
      userId: inactiveUser.id,
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
      title: "Nova solicitação atribuída",
      message: "Uma solicitação foi atribuída a você.",
    });
    const missing = await createNotification({
      userId: randomUUID(),
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
      title: "Nova solicitação atribuída",
      message: "Uma solicitação foi atribuída a você.",
    });

    assert.equal(crossTenant, null);
    assert.equal(inactive, null);
    assert.equal(missing, null);
    assert.equal(
      await prisma.notification.count({
        where: {
          userId: { in: [executorB.id, inactiveUser.id] },
          municipalityId: municipalityAId,
        },
      }),
      0,
    );

    const createdCount = await createNotificationsForUsers({
      userIds: [executorA.id, executorA.id, executorB.id, inactiveUser.id],
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
      title: "Nova solicitação atribuída",
      message: "Uma solicitação foi atribuída a você.",
      data: { serviceRequestId: randomUUID() },
    });

    assert.equal(createdCount, 1);

    const municipalityFree = await createNotification({
      userId: executorB.id,
      municipalityId: null,
      type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
      title: "Aviso geral",
      message: "Esta notificação não possui escopo municipal.",
    });

    assert.ok(municipalityFree);
    assert.equal(municipalityFree.userId, executorB.id);
    assert.equal(municipalityFree.municipalityId, null);
  });

  it("lista apenas notificações próprias e valida paginação", async () => {
    const tokenA = signAccessToken(citizenA);

    await markAllNotificationsAsRead(citizenA.id);

    const baselineTotal = await prisma.notification.count({
      where: {
        userId: citizenA.id,
      },
    });

    const otherNotification = await createNotification({
      userId: citizenB.id,
      municipalityId: municipalityBId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: { serviceRequestId: randomUUID() },
    });

    assert.ok(otherNotification);

    const readNotification = await createNotification({
      userId: citizenA.id,
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: { serviceRequestId: randomUUID() },
    });

    assert.ok(readNotification);

    await markNotificationAsRead(readNotification.id, citizenA.id);

    const unreadNotification = await createNotification({
      userId: citizenA.id,
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
      title: "Solicitação atualizada",
      message: "Sua solicitação foi atualizada.",
      data: { serviceRequestId: randomUUID() },
    });

    assert.ok(unreadNotification);

    const unreadResult = await api(
      "/api/notifications?page=1&limit=100&unreadOnly=true",
      tokenA,
    );
    const unreadBody = objectBody(unreadResult.body);

    assert.equal(
      unreadResult.httpStatus,
      200,
      JSON.stringify(unreadResult.body),
    );
    assert.ok(Array.isArray(unreadBody.data));
    assert.equal(unreadBody.data.length, 1);
    assert.deepEqual(unreadBody.meta, {
      page: 1,
      limit: 100,
      total: 1,
      totalPages: 1,
    });

    assert.match(
      JSON.stringify(unreadBody.data),
      new RegExp(unreadNotification.id),
    );
    assert.doesNotMatch(
      JSON.stringify(unreadBody.data),
      new RegExp(readNotification.id),
    );
    assert.doesNotMatch(
      JSON.stringify(unreadBody.data),
      new RegExp(otherNotification.id),
    );

    const allResult = await api(
      "/api/notifications?page=1&limit=100&unreadOnly=false",
      tokenA,
    );
    const allBody = objectBody(allResult.body);

    assert.equal(allResult.httpStatus, 200, JSON.stringify(allResult.body));
    assert.ok(Array.isArray(allBody.data));
    assert.equal(allBody.data.length, baselineTotal + 2);
    assert.deepEqual(allBody.meta, {
      page: 1,
      limit: 100,
      total: baselineTotal + 2,
      totalPages: Math.ceil((baselineTotal + 2) / 100),
    });

    assert.match(JSON.stringify(allBody.data), new RegExp(readNotification.id));
    assert.match(
      JSON.stringify(allBody.data),
      new RegExp(unreadNotification.id),
    );
    assert.doesNotMatch(
      JSON.stringify(allBody.data),
      new RegExp(otherNotification.id),
    );

    const invalidBoolean = await api(
      "/api/notifications?unreadOnly=abc",
      tokenA,
    );
    assert.equal(
      invalidBoolean.httpStatus,
      400,
      JSON.stringify(invalidBoolean.body),
    );

    const invalidLimit = await api("/api/notifications?limit=101", tokenA);
    assert.equal(
      invalidLimit.httpStatus,
      400,
      JSON.stringify(invalidLimit.body),
    );

    const negativePage = await api("/api/notifications?page=-1", tokenA);
    assert.equal(
      negativePage.httpStatus,
      400,
      JSON.stringify(negativePage.body),
    );
  });

  it("impede IDOR ao marcar notificação de outro usuário", async () => {
    const tokenA = signAccessToken(citizenA);
    const notificationB = await createNotification({
      userId: citizenB.id,
      municipalityId: municipalityBId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: { serviceRequestId: randomUUID() },
    });

    assert.ok(notificationB);

    const result = await api(
      `/api/notifications/${notificationB.id}/read`,
      tokenA,
      { method: "PATCH" },
    );

    assert.equal(result.httpStatus, 404, JSON.stringify(result.body));

    const persisted = await prisma.notification.findUniqueOrThrow({
      where: { id: notificationB.id },
      select: { readAt: true },
    });

    assert.equal(persisted.readAt, null);
  });

  it("marca todas como lidas somente para o usuário autenticado", async () => {
    const tokenA = signAccessToken(citizenA);
    const notificationA = await createNotification({
      userId: citizenA.id,
      municipalityId: municipalityAId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: { serviceRequestId: randomUUID() },
    });
    const notificationB = await createNotification({
      userId: citizenB.id,
      municipalityId: municipalityBId,
      type: NotificationType.SERVICE_REQUEST_CREATED,
      title: "Solicitação recebida",
      message: "Recebemos sua solicitação e ela será analisada.",
      data: { serviceRequestId: randomUUID() },
    });

    assert.ok(notificationA);
    assert.ok(notificationB);

    const result = await api("/api/notifications/read-all", tokenA, {
      method: "PATCH",
    });

    assert.equal(result.httpStatus, 200, JSON.stringify(result.body));

    const [persistedA, persistedB] = await Promise.all([
      prisma.notification.findUniqueOrThrow({
        where: { id: notificationA.id },
        select: { readAt: true },
      }),
      prisma.notification.findUniqueOrThrow({
        where: { id: notificationB.id },
        select: { readAt: true },
      }),
    ]);

    assert.ok(persistedA.readAt);
    assert.equal(persistedB.readAt, null);
  });

  it("notifica criação com triagem automática sem duplicar mudança de status", async () => {
    const clientRequestId = randomUUID();
    const result = await createServiceRequestWithMetadata({
      description: `Solicitação com triagem automática ${runId}`,
      categoryId: serviceCategoryAId,
      clientRequestId,
      imageUrls: [],
      latitude: -16.6869,
      longitude: -49.2648,
      street: "Rua das Notificações",
      district: "Centro",
      city: municipalityAName,
      state: "GO",
      citizenId: citizenA.id,
    });

    assert.ok(result.serviceRequest);
    const serviceRequestId = result.serviceRequest.id;
    fixtureIds.serviceRequestIds.push(serviceRequestId);

    assert.equal(
      await notificationCount({
        userId: citizenA.id,
        type: NotificationType.SERVICE_REQUEST_CREATED,
        serviceRequestId,
      }),
      1,
    );
    assert.equal(
      await notificationCount({
        userId: citizenA.id,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        serviceRequestId,
      }),
      0,
    );
    assert.equal(
      await notificationCount({
        userId: departmentManagerA.id,
        type: NotificationType.SERVICE_REQUEST_ROUTED,
        serviceRequestId,
      }),
      1,
    );
    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_ROUTED,
        serviceRequestId,
      }),
      0,
    );
    await assertOtherMunicipalityNotNotified(serviceRequestId);
    const emails = await prisma.notificationEmailDelivery.findMany({ where: { serviceRequestId } });
    assert.equal(emails.length, 1);
    assert.equal(emails[0].recipientEmail, departmentManagerA.email);
    assert.equal(emails[0].status, "PENDING");

    await createServiceRequestWithMetadata({
      description: `Solicitação com triagem automática ${runId}`,
      categoryId: serviceCategoryAId,
      clientRequestId,
      imageUrls: [], latitude: -16.6869, longitude: -49.2648,
      street: "Rua das Notificações", district: "Centro", city: municipalityAName,
      state: "GO", citizenId: citizenA.id,
    });
    assert.equal(await prisma.notificationEmailDelivery.count({ where: { serviceRequestId } }), 1);
  });

  it("notifica encaminhamento manual ao cidadão e à secretaria correta", async () => {
    const serviceRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      status: ServiceRequestStatus.IN_ANALYSIS,
    });

    await forwardServiceRequestToDepartment({
      serviceRequestId: serviceRequest.id,
      departmentId: departmentAId,
      managerId: managerA.id,
      managerMunicipalityId: municipalityAId,
    });

    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: serviceRequest.id,
      oldStatus: ServiceRequestStatus.IN_ANALYSIS,
      newStatus: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    });
    assert.equal(
      await notificationCount({
        userId: departmentManagerA.id,
        type: NotificationType.SERVICE_REQUEST_ROUTED,
        serviceRequestId: serviceRequest.id,
      }),
      1,
    );
    await assertOtherMunicipalityNotNotified(serviceRequest.id);
    const emails = await prisma.notificationEmailDelivery.findMany({ where: { serviceRequestId: serviceRequest.id } });
    assert.equal(emails.length, 1);
    assert.equal(emails[0].recipientEmail, departmentManagerA.email);
  });

  it("notifica somente novos executores atribuídos e preserva município", async () => {
    const serviceRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    });

    await assignExecutorsToServiceRequest(serviceRequest.id, [executorA.id], {
      id: departmentManagerA.id,
      role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
    });

    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
        serviceRequestId: serviceRequest.id,
      }),
      1,
    );
    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: serviceRequest.id,
      oldStatus: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      newStatus: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    });

    await assignExecutorsToServiceRequest(serviceRequest.id, [executorA.id], {
      id: departmentManagerA.id,
      role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
    });

    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
        serviceRequestId: serviceRequest.id,
      }),
      1,
    );
    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: serviceRequest.id,
      oldStatus: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      newStatus: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
      count: 1,
    });
    assert.equal(
      await notificationCount({
        userId: executorB.id,
        type: NotificationType.SERVICE_REQUEST_EXECUTOR_ASSIGNED,
        serviceRequestId: serviceRequest.id,
      }),
      0,
    );
    await assertOtherMunicipalityNotNotified(serviceRequest.id);
    const emails = await prisma.notificationEmailDelivery.findMany({ where: { serviceRequestId: serviceRequest.id } });
    assert.equal(emails.length, 1);
    assert.equal(emails[0].recipientEmail, executorA.email);
  });

  it("a fila de e-mails participa da transação e não sobrevive a rollback", async () => {
    const request = await createRequest({ citizenId: citizenA.id, municipalityId: municipalityAId,
      departmentId: departmentAId, status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT });
    await assert.rejects(prisma.$transaction(async (tx) => {
      await createNotification({ userId: departmentManagerA.id, municipalityId: municipalityAId,
        type: NotificationType.SERVICE_REQUEST_ROUTED, title: "Demanda", message: "Demanda",
        data: { serviceRequestId: request.id } }, tx);
      throw new Error("Simulated rollback");
    }), /Simulated rollback/);
    assert.equal(await prisma.notificationEmailDelivery.count({ where: { serviceRequestId: request.id } }), 0);
  });

  it("novos executores recebem aviso, antigos não recebem repetição e a concorrência não duplica envios", async () => {
    const request = await createRequest({ citizenId: citizenA.id, municipalityId: municipalityAId,
      departmentId: departmentAId, status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT });
    const otherExecutor = await createUser({ name: "Segundo executor", email: uniqueEmail("executor.novo"),
      cpf: uniqueCpf(), role: UserRole.EXECUTOR, municipalityId: municipalityAId, departmentId: departmentAId });
    const secretary = { id: departmentManagerA.id, role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: municipalityAId, departmentId: departmentAId };
    await assignExecutorsToServiceRequest(request.id, [executorA.id], secretary);
    await assignExecutorsToServiceRequest(request.id, [otherExecutor.id], secretary);
    await assignExecutorsToServiceRequest(request.id, [otherExecutor.id], secretary);
    const emails = await prisma.notificationEmailDelivery.findMany({ where: { serviceRequestId: request.id } });
    assert.equal(emails.length, 2);
    const keys: string[] = [];
    const transport = { send: async (_message: unknown, key: string) => { keys.push(key); return `provider-${key}`; } };
    await Promise.all([
      runNotificationEmailWorkerOnce(new PrismaNotificationEmailRepository(), transport),
      runNotificationEmailWorkerOnce(new PrismaNotificationEmailRepository(), transport),
    ]);
    assert.equal(keys.length, new Set(keys).size);
    const saved = await prisma.notificationEmailDelivery.findMany({ where: { serviceRequestId: request.id } });
    assert.equal(saved.find((email) => email.recipientEmail === executorA.email)?.status, "SKIPPED");
    const newEmail = saved.find((email) => email.recipientEmail === otherExecutor.email)!;
    assert.equal(newEmail.status, "SENT");
    assert.equal(keys.filter((key) => key === `urbanize-demand-email/${newEmail.id}`).length, 1);
  });

  it("notifica cidadão e perfis operacionais na conclusão e rejeição", async () => {
    const serviceRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.IN_PROGRESS,
    });
    await prisma.serviceRequestExecutor.create({
      data: {
        serviceRequestId: serviceRequest.id,
        executorId: executorA.id,
        assignedById: departmentManagerA.id,
      },
    });

    await completeExecutorServiceRequestService({
      serviceRequestId: serviceRequest.id,
      executorId: executorA.id,
      imageUrls: ["/uploads/service-request-completions/notificacao-fluxo.png"],
    });

    assert.equal(
      await notificationCount({
        userId: departmentManagerA.id,
        type: NotificationType.SERVICE_REQUEST_COMPLETION_SUBMITTED,
        serviceRequestId: serviceRequest.id,
      }),
      1,
    );
    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: serviceRequest.id,
      oldStatus: ServiceRequestStatus.IN_PROGRESS,
      newStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
    });

    await rejectDepartmentCompletion({
      serviceRequestId: serviceRequest.id,
      departmentManagerId: departmentManagerA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      reason: "É necessário complementar as evidências",
    });

    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_COMPLETION_REJECTED,
        serviceRequestId: serviceRequest.id,
      }),
      1,
    );
    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: serviceRequest.id,
      oldStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
      newStatus: ServiceRequestStatus.IN_PROGRESS,
      count: 2,
    });
    await assertOtherMunicipalityNotNotified(serviceRequest.id);
  });

  it("notifica o cidadão quando a conclusão é aprovada", async () => {
    const serviceRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.IN_PROGRESS,
    });
    await prisma.serviceRequestExecutor.create({
      data: {
        serviceRequestId: serviceRequest.id,
        executorId: executorA.id,
        assignedById: departmentManagerA.id,
      },
    });
    await completeExecutorServiceRequestService({
      serviceRequestId: serviceRequest.id,
      executorId: executorA.id,
      imageUrls: ["/uploads/service-request-completions/notificacao-aprovacao.png"],
    });

    await validateDepartmentCompletion({
      serviceRequestId: serviceRequest.id,
      departmentManagerId: departmentManagerA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
    });

    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: serviceRequest.id,
      oldStatus: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
      newStatus: ServiceRequestStatus.COMPLETED,
      count: 2,
    });
    await assertOtherMunicipalityNotNotified(serviceRequest.id);
  });

  it("notifica retorno ao gestor e remoção do último executor", async () => {
    const returnedRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    });

    await returnServiceRequestToManager({
      serviceRequestId: returnedRequest.id,
      departmentManagerId: departmentManagerA.id,
      departmentManagerMunicipalityId: municipalityAId,
      departmentManagerDepartmentId: departmentAId,
      reason: "Solicitação precisa de nova análise municipal",
    });

    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: returnedRequest.id,
      oldStatus: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      newStatus: ServiceRequestStatus.RETURNED,
    });
    await assertOtherMunicipalityNotNotified(returnedRequest.id);

    const removalRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    });
    await prisma.serviceRequestExecutor.create({
      data: {
        serviceRequestId: removalRequest.id,
        executorId: executorA.id,
        assignedById: departmentManagerA.id,
      },
    });

    await removeExecutorFromServiceRequest(
      removalRequest.id,
      executorA.id,
      {
        id: departmentManagerA.id,
        role: UserRole.DEPARTMENT_MANAGER,
        municipalityId: municipalityAId,
        departmentId: departmentAId,
      },
    );

    await assertStatusNotification({
      userId: citizenA.id,
      serviceRequestId: removalRequest.id,
      oldStatus: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
      newStatus: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    });
    await assertOtherMunicipalityNotNotified(removalRequest.id);
  });

  it("notifica mudança real de status, prioridade, conclusão, rejeição e cancelamento", async () => {
    const statusRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      status: ServiceRequestStatus.RECEIVED,
    });

    await updateServiceRequestStatus(
      statusRequest.id,
      ServiceRequestStatus.IN_ANALYSIS,
      {
        id: managerA.id,
        role: UserRole.MANAGER,
        municipalityId: municipalityAId,
      },
    );

    assert.equal(
      await notificationCount({
        userId: citizenA.id,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        serviceRequestId: statusRequest.id,
      }),
      1,
    );

    await assert.rejects(
      updateServiceRequestStatus(
        statusRequest.id,
        ServiceRequestStatus.IN_ANALYSIS,
        {
          id: managerA.id,
          role: UserRole.MANAGER,
          municipalityId: municipalityAId,
        },
      ),
    );
    assert.equal(
      await notificationCount({
        userId: citizenA.id,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        serviceRequestId: statusRequest.id,
      }),
      1,
    );

    const priorityRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.IN_PROGRESS,
    });
    await prisma.serviceRequestExecutor.create({
      data: {
        serviceRequestId: priorityRequest.id,
        executorId: executorA.id,
        assignedById: departmentManagerA.id,
      },
    });

    await updateServiceRequestPriority({
      serviceRequestId: priorityRequest.id,
      priority: ServiceRequestPriority.URGENT,
      authUser: {
        id: departmentManagerA.id,
        role: UserRole.DEPARTMENT_MANAGER,
        municipalityId: municipalityAId,
        departmentId: departmentAId,
      },
    });

    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_PRIORITY_CHANGED,
        serviceRequestId: priorityRequest.id,
      }),
      1,
    );
    assert.equal(
      await notificationCount({
        userId: executorB.id,
        type: NotificationType.SERVICE_REQUEST_PRIORITY_CHANGED,
        serviceRequestId: priorityRequest.id,
      }),
      0,
    );

    await completeExecutorServiceRequestService({
      serviceRequestId: priorityRequest.id,
      executorId: executorA.id,
      imageUrls: ["/uploads/service-request-completions/notificacao.png"],
      note: "Conclusão para teste de notificação",
    });

    assert.equal(
      await notificationCount({
        userId: departmentManagerA.id,
        type: NotificationType.SERVICE_REQUEST_COMPLETION_SUBMITTED,
        serviceRequestId: priorityRequest.id,
      }),
      1,
    );

    await rejectDepartmentCompletion({
      serviceRequestId: priorityRequest.id,
      departmentManagerId: departmentManagerA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      reason: "Fotos insuficientes para validar a conclusão",
    });

    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_COMPLETION_REJECTED,
        serviceRequestId: priorityRequest.id,
      }),
      1,
    );

    const cancelRequest = await createRequest({
      citizenId: citizenA.id,
      municipalityId: municipalityAId,
      departmentId: departmentAId,
      status: ServiceRequestStatus.TEAM_ASSIGNED,
    });
    await prisma.serviceRequestExecutor.create({
      data: {
        serviceRequestId: cancelRequest.id,
        executorId: executorA.id,
        assignedById: departmentManagerA.id,
      },
    });

    await updateServiceRequestStatus(
      cancelRequest.id,
      ServiceRequestStatus.CANCELED,
      {
        id: managerA.id,
        role: UserRole.MANAGER,
        municipalityId: municipalityAId,
      },
    );

    assert.equal(
      await notificationCount({
        userId: citizenA.id,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        serviceRequestId: cancelRequest.id,
      }),
      1,
    );
    assert.equal(
      await notificationCount({
        userId: executorA.id,
        type: NotificationType.SERVICE_REQUEST_STATUS_CHANGED,
        serviceRequestId: cancelRequest.id,
      }),
      1,
    );
  });
});
