import "./loadTestEnv";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { PushPlatform, UserRole } from "@prisma/client";

import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { generateAccessToken } from "../src/services/authService";

interface ApiResult {
  httpStatus: number;
  body: unknown;
}

const runId = randomUUID();
const cpfRunPrefix = (BigInt(`0x${runId.replace(/-/g, "")}`) % 1_000_000_000n)
  .toString()
  .padStart(9, "0");
let cpfSequence = 0;

const fixtureIds = {
  userIds: [] as string[],
};
const fixtureTokens = new Set<string>();

let server: Server | undefined;
let baseUrl = "";
let userA: Awaited<ReturnType<typeof createUser>>;
let userB: Awaited<ReturnType<typeof createUser>>;
let userAToken = "";
let userBToken = "";

function uniqueCpf() {
  const sequence = cpfSequence.toString().padStart(2, "0");
  cpfSequence += 1;

  return `${cpfRunPrefix}${sequence}`;
}

function expoToken(label: string, legacy = false) {
  const prefix = legacy ? "ExponentPushToken" : "ExpoPushToken";
  const token = `${prefix}[${runId}-${label}]`;

  fixtureTokens.add(token);
  return token;
}

async function createUser(label: string) {
  const user = await prisma.user.create({
    data: {
      name: `Push Token ${label}`,
      email: `push-token.${label}.${runId}@test.local`,
      cpf: uniqueCpf(),
      role: UserRole.CITIZEN,
      isActive: true,
      emailVerifiedAt: new Date(),
    },
  });

  fixtureIds.userIds.push(user.id);
  return user;
}

async function api(
  path: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}${path}`, options);
  const body = await response.json().catch(() => ({}));

  return {
    httpStatus: response.status,
    body,
  };
}

function jsonOptions(
  method: "POST" | "DELETE",
  body: unknown,
  token?: string,
): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}

function objectBody(body: unknown) {
  assert.ok(body && typeof body === "object" && !Array.isArray(body));
  return body as Record<string, unknown>;
}

async function register(token: string, expoPushToken: string, platform = "IOS") {
  return api(
    "/api/push-tokens",
    jsonOptions("POST", { expoPushToken, platform }, token),
  );
}

async function unregister(token: string, expoPushToken: string) {
  return api(
    "/api/push-tokens",
    jsonOptions("DELETE", { expoPushToken }, token),
  );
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

  userA = await createUser("a");
  userB = await createUser("b");
  userAToken = generateAccessToken(userA);
  userBToken = generateAccessToken(userB);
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
    if (fixtureTokens.size > 0) {
      await attempt("remover push tokens", () =>
        prisma.pushToken.deleteMany({
          where: {
            expoPushToken: { in: [...fixtureTokens] },
          },
        }),
      );
    }

    if (fixtureIds.userIds.length > 0) {
      await attempt("remover usuários", () =>
        prisma.user.deleteMany({
          where: {
            id: { in: fixtureIds.userIds },
          },
        }),
      );
    }

    await attempt("confirmar ausência dos fixtures", async () => {
      const [pushTokens, users] = await Promise.all([
        prisma.pushToken.count({
          where: {
            expoPushToken: { in: [...fixtureTokens] },
          },
        }),
        prisma.user.count({
          where: {
            id: { in: fixtureIds.userIds },
          },
        }),
      ]);

      if (pushTokens + users > 0) {
        throw new Error(
          `Fixtures remanescentes: ${JSON.stringify({ pushTokens, users })}`,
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
        "Falha ao limpar fixtures de push tokens:",
        ...cleanupErrors.map((error) => `- ${error.message}`),
      ].join("\n"),
    );
  }
});

describe("push tokens", { concurrency: false }, () => {
  it("rejeita registro sem autenticação", async () => {
    const response = await api(
      "/api/push-tokens",
      jsonOptions("POST", {
        expoPushToken: expoToken("unauthenticated-post"),
        platform: "IOS",
      }),
    );

    assert.equal(response.httpStatus, 401);
  });

  it("rejeita desregistro sem autenticação", async () => {
    const response = await api(
      "/api/push-tokens",
      jsonOptions("DELETE", {
        expoPushToken: expoToken("unauthenticated-delete"),
      }),
    );

    assert.equal(response.httpStatus, 401);
  });

  it("rejeita Expo Push Token inválido", async () => {
    const response = await register(userAToken, "token-invalido");

    assert.equal(response.httpStatus, 400);
  });

  it("rejeita plataforma inválida", async () => {
    const response = await register(
      userAToken,
      expoToken("invalid-platform"),
      "WEB",
    );

    assert.equal(response.httpStatus, 400);
  });

  it("aceita o formato legado ExponentPushToken", async () => {
    const token = expoToken("legacy", true);
    const response = await register(userAToken, token);

    assert.equal(response.httpStatus, 200);
    assert.equal(
      await prisma.pushToken.count({ where: { expoPushToken: token } }),
      1,
    );
  });

  const registrationToken = expoToken("registration");

  it("permite que um usuário autenticado registre um token", async () => {
    const response = await register(userAToken, registrationToken);
    const body = objectBody(response.body);

    assert.equal(response.httpStatus, 200);
    assert.equal(body.platform, PushPlatform.IOS);
    assert.equal(body.isActive, true);
    assert.equal(typeof body.id, "string");
    assert.equal(typeof body.lastSeenAt, "string");
    assert.equal("expoPushToken" in body, false);
    assert.equal("userId" in body, false);
  });

  it("associa o token ao usuário do JWT", async () => {
    const stored = await prisma.pushToken.findUniqueOrThrow({
      where: { expoPushToken: registrationToken },
    });

    assert.equal(stored.userId, userA.id);
  });

  it("mantém o registro idempotente para o mesmo token", async () => {
    const beforeRecord = await prisma.pushToken.findUniqueOrThrow({
      where: { expoPushToken: registrationToken },
    });
    const response = await register(userAToken, registrationToken);
    const afterRecords = await prisma.pushToken.findMany({
      where: { expoPushToken: registrationToken },
    });

    assert.equal(response.httpStatus, 200);
    assert.equal(afterRecords.length, 1);
    assert.equal(afterRecords[0]?.id, beforeRecord.id);
  });

  it("atualiza lastSeenAt e plataforma mantendo o token ativo", async () => {
    const oldLastSeenAt = new Date("2020-01-01T00:00:00.000Z");
    await prisma.pushToken.update({
      where: { expoPushToken: registrationToken },
      data: { lastSeenAt: oldLastSeenAt },
    });

    const response = await register(
      userAToken,
      registrationToken,
      "ANDROID",
    );
    const stored = await prisma.pushToken.findUniqueOrThrow({
      where: { expoPushToken: registrationToken },
    });

    assert.equal(response.httpStatus, 200);
    assert.equal(stored.platform, PushPlatform.ANDROID);
    assert.equal(stored.isActive, true);
    assert.ok(stored.lastSeenAt.getTime() > oldLastSeenAt.getTime());
  });

  it("reativa um token desativado ao registrá-lo novamente", async () => {
    await prisma.pushToken.update({
      where: { expoPushToken: registrationToken },
      data: { isActive: false },
    });

    const response = await register(userAToken, registrationToken);
    const stored = await prisma.pushToken.findUniqueOrThrow({
      where: { expoPushToken: registrationToken },
    });

    assert.equal(response.httpStatus, 200);
    assert.equal(stored.isActive, true);
  });

  it("transfere ownership quando outra conta registra o mesmo token", async () => {
    const token = expoToken("ownership-transfer");
    assert.equal((await register(userAToken, token)).httpStatus, 200);
    assert.equal((await register(userBToken, token)).httpStatus, 200);

    const records = await prisma.pushToken.findMany({
      where: { expoPushToken: token },
    });

    assert.equal(records.length, 1);
    assert.equal(records[0]?.userId, userB.id);
    assert.equal(records[0]?.isActive, true);
  });

  const ownToken = expoToken("own-unregister");

  it("permite desregistrar o próprio token", async () => {
    assert.equal((await register(userAToken, ownToken)).httpStatus, 200);

    const response = await unregister(userAToken, ownToken);
    const stored = await prisma.pushToken.findUniqueOrThrow({
      where: { expoPushToken: ownToken },
    });

    assert.equal(response.httpStatus, 200);
    assert.deepEqual(response.body, { success: true });
    assert.equal(stored.isActive, false);
  });

  it("mantém o desregistro idempotente", async () => {
    const first = await unregister(userAToken, ownToken);
    const nonexistent = await unregister(
      userAToken,
      expoToken("never-registered"),
    );

    assert.equal(first.httpStatus, 200);
    assert.deepEqual(first.body, { success: true });
    assert.equal(nonexistent.httpStatus, 200);
    assert.deepEqual(nonexistent.body, { success: true });
  });

  it("impede que um usuário desative token pertencente a outro", async () => {
    const token = expoToken("other-user-protected");
    assert.equal((await register(userBToken, token)).httpStatus, 200);

    const response = await unregister(userAToken, token);
    const stored = await prisma.pushToken.findUniqueOrThrow({
      where: { expoPushToken: token },
    });

    assert.equal(response.httpStatus, 200);
    assert.equal(stored.userId, userB.id);
    assert.equal(stored.isActive, true);
  });

  it("não aceita userId informado no body", async () => {
    const token = expoToken("body-user-id");
    const response = await api(
      "/api/push-tokens",
      jsonOptions(
        "POST",
        {
          expoPushToken: token,
          platform: "IOS",
          userId: userB.id,
        },
        userAToken,
      ),
    );

    assert.equal(response.httpStatus, 400);
    assert.equal(
      await prisma.pushToken.count({ where: { expoPushToken: token } }),
      0,
    );
  });
});
