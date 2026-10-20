import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import {
  CitizenAccountDeletionStatus,
  ServiceRequestStatus,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";

import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import {
  buildCitizenAccountReactivationUrl,
  deleteDueCitizenAccounts,
} from "../src/services/citizenAccountDeletionService";
import {
  CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS,
  generateCitizenAccountReactivationToken,
  hashCitizenAccountDeletionCode,
  hashCitizenAccountReactivationToken,
  matchesCitizenAccountDeletionCode,
  matchesCitizenAccountReactivationToken,
} from "../src/utils/citizenAccountDeletionSecurity";
import { hashPassword } from "../src/utils/hash";
import { swaggerSpec } from "../src/config/swagger";

interface Credentials {
  id: string;
  email: string;
  password: string;
}

interface ApiResult {
  httpStatus: number;
  body: any;
  headers: Headers;
}

interface MobileAuthSession {
  accessToken: string;
  refreshToken: string;
}

let server: Server | undefined;
let baseUrl = "";
let fixtureSequence = 0;

const createdRequestIds: string[] = [];
const fixtureEmailPrefix = "account-deletion.";
const fixturePassword = "ExclusaoSegura@123";

async function api(
  path: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}${path}`, options);
  const body = await response.json().catch(() => ({}));

  return {
    httpStatus: response.status,
    body,
    headers: response.headers,
  };
}

function authHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
  };
}

function jsonOptions(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  token: string | undefined,
  body?: unknown,
): RequestInit {
  return {
    method,
    headers: {
      ...(token ? authHeaders(token) : {}),
      "Content-Type": "application/json",
    },
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  };
}

async function createCitizen(): Promise<Credentials> {
  fixtureSequence += 1;

  const suffix = fixtureSequence
    .toString()
    .padStart(3, "0");
  const email = `${fixtureEmailPrefix}${suffix}@test.local`;
  const cpf = `19900000${suffix}`;

  const user = await prisma.user.create({
    data: {
      name: `Cidadão Exclusão ${suffix}`,
      email,
      cpf,
      password: await hashPassword(fixturePassword),
      birthDate: new Date("2000-01-15T00:00:00.000Z"),
      role: UserRole.CITIZEN,
      isActive: true,
      emailVerifiedAt: new Date(),
    },
    select: {
      id: true,
      email: true,
    },
  });

  return {
    ...user,
    password: fixturePassword,
  };
}

async function loginMobile(
  credentials: Credentials,
): Promise<MobileAuthSession> {
  const result = await api(
    "/api/auth/mobile/login",
    jsonOptions("POST", undefined, {
      email: credentials.email,
      password: credentials.password,
    }),
  );

  assert.equal(
    result.httpStatus,
    200,
    JSON.stringify(result.body),
  );
  assert.match(
    result.headers.get("cache-control") ?? "",
    /no-store/i,
  );
  assert.equal(typeof result.body.accessToken, "string");
  assert.match(
    result.body.refreshToken,
    /^[A-Fa-f0-9]{128}$/,
  );

  return {
    accessToken: result.body.accessToken,
    refreshToken: result.body.refreshToken,
  };
}

async function requestDeletionCode(accessToken: string) {
  return api("/api/me/account-deletion/request-code", {
    method: "POST",
    headers: authHeaders(accessToken),
  });
}

async function setKnownDeletionCode(
  userId: string,
  code: string,
) {
  return prisma.citizenAccountDeletion.update({
    where: {
      userId,
    },
    data: {
      codeHash: hashCitizenAccountDeletionCode(
        userId,
        code,
      ),
      attempts: 0,
      codeExpiresAt: new Date(
        Date.now() + 10 * 60 * 1000,
      ),
    },
  });
}

async function closeServer() {
  if (!server) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    server?.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

async function cleanupFixtures() {
  if (createdRequestIds.length > 0) {
    await prisma.serviceRequestHistory.deleteMany({
      where: {
        serviceRequestId: {
          in: createdRequestIds,
        },
      },
    });

    await prisma.serviceRequest.deleteMany({
      where: {
        id: {
          in: createdRequestIds,
        },
      },
    });
  }

  const users = await prisma.user.findMany({
    where: {
      email: {
        startsWith: fixtureEmailPrefix,
      },
    },
    select: {
      id: true,
    },
  });

  const userIds = users.map((user) => user.id);

  if (userIds.length === 0) {
    return;
  }

  await prisma.citizenAccountDeletion.deleteMany({
    where: {
      userId: {
        in: userIds,
      },
    },
  });

  await prisma.refreshToken.deleteMany({
    where: {
      userId: {
        in: userIds,
      },
    },
  });

  await prisma.citizenAddress.deleteMany({
    where: {
      userId: {
        in: userIds,
      },
    },
  });

  await prisma.user.deleteMany({
    where: {
      id: {
        in: userIds,
      },
    },
  });
}

before(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const candidate = app.listen(
      0,
      "127.0.0.1",
      () => {
        resolve(candidate);
      },
    );

    candidate.once("error", reject);
  });

  const address = server.address();

  assert.ok(address && typeof address !== "string");

  baseUrl =
    `http://127.0.0.1:${
      (address as AddressInfo).port
    }`;
});

after(async () => {
  await closeServer();

  try {
    await cleanupFixtures();
  } finally {
    await prisma.$disconnect();
  }
});

describe(
  "exclusão de conta do cidadão",
  { concurrency: false },
  () => {
    it("documenta as três operações sem expor segredos", () => {
      const document = swaggerSpec as unknown as {
        paths: Record<
          string,
          Record<string, Record<string, unknown>>
        >;
      };

      const requestCode =
        document.paths[
          "/me/account-deletion/request-code"
        ]?.post;
      const confirm =
        document.paths[
          "/me/account-deletion/confirm"
        ]?.post;
      const reactivate =
        document.paths[
          "/auth/account-reactivation"
        ]?.post;

      assert.ok(requestCode);
      assert.ok(confirm);
      assert.ok(reactivate);
      assert.deepEqual(
        reactivate.security,
        [],
      );
      assert.match(
        JSON.stringify(confirm),
        /recoveryPeriodDays/,
      );

      const serialized = JSON.stringify({
        requestCode,
        confirm,
        reactivate,
      });

      assert.doesNotMatch(
        serialized,
        /EMAIL_VERIFICATION_SECRET|RESEND_API_KEY/i,
      );
    });

    it("mantém o token de reativação fora da query string", () => {
      const token = "a".repeat(64);
      const reactivationUrl = new URL(
        buildCitizenAccountReactivationUrl(token),
      );

      assert.equal(
        reactivationUrl.pathname,
        "/conta/reativar",
      );
      assert.equal(reactivationUrl.search, "");
      assert.equal(
        reactivationUrl.searchParams.get("token"),
        null,
      );
      assert.equal(
        reactivationUrl.hash,
        `#token=${token}`,
      );
    });

    it("protege códigos e tokens com hash e comparação segura", () => {
      const userId = "user-security-test";
      const otherUserId = "other-security-test";
      const code = "483921";
      const codeHash =
        hashCitizenAccountDeletionCode(
          userId,
          code,
        );

      assert.match(codeHash, /^[a-f0-9]{64}$/);
      assert.equal(
        matchesCitizenAccountDeletionCode(
          userId,
          code,
          codeHash,
        ),
        true,
      );
      assert.equal(
        matchesCitizenAccountDeletionCode(
          otherUserId,
          code,
          codeHash,
        ),
        false,
      );
      assert.equal(
        matchesCitizenAccountDeletionCode(
          userId,
          "000000",
          codeHash,
        ),
        false,
      );

      const token =
        generateCitizenAccountReactivationToken();
      const tokenHash =
        hashCitizenAccountReactivationToken(token);

      assert.match(token, /^[a-f0-9]{64}$/);
      assert.match(tokenHash, /^[a-f0-9]{64}$/);
      assert.notEqual(token, tokenHash);
      assert.equal(
        matchesCitizenAccountReactivationToken(
          token,
          tokenHash,
        ),
        true,
      );
      assert.equal(
        matchesCitizenAccountReactivationToken(
          token.toUpperCase(),
          tokenHash,
        ),
        false,
      );
    });

    it("envia o código sem revelar o segredo e respeita o intervalo de reenvio", async () => {
      const citizen = await createCitizen();
      const session = await loginMobile(citizen);

      const firstRequest =
        await requestDeletionCode(
          session.accessToken,
        );

      assert.equal(
        firstRequest.httpStatus,
        200,
        JSON.stringify(firstRequest.body),
      );
      assert.match(
        firstRequest.headers.get("cache-control") ?? "",
        /no-store/i,
      );
      assert.equal(
        firstRequest.body.expiresInSeconds,
        600,
      );
      assert.equal(
        firstRequest.body.resendAvailableInSeconds,
        60,
      );
      assert.equal("code" in firstRequest.body, false);

      const deletion =
        await prisma.citizenAccountDeletion.findUnique({
          where: {
            userId: citizen.id,
          },
        });

      assert.ok(deletion);
      assert.equal(
        deletion.status,
        CitizenAccountDeletionStatus.PENDING_CONFIRMATION,
      );
      assert.match(
        deletion.codeHash ?? "",
        /^[a-f0-9]{64}$/,
      );
      assert.equal(deletion.attempts, 0);
      assert.ok(
        (deletion.codeExpiresAt?.getTime() ?? 0) >
          Date.now(),
      );
      assert.ok(
        (deletion.resendAvailableAt?.getTime() ?? 0) >
          Date.now(),
      );

      const immediateResend =
        await requestDeletionCode(
          session.accessToken,
        );

      assert.equal(
        immediateResend.httpStatus,
        429,
        JSON.stringify(immediateResend.body),
      );
      assert.match(
        immediateResend.headers.get("cache-control") ?? "",
        /no-store/i,
      );
    });

    it("bloqueia o código após cinco tentativas e permite gerar outro", async () => {
      const citizen = await createCitizen();
      const session = await loginMobile(citizen);
      const correctCode = "482731";

      const codeRequest =
        await requestDeletionCode(
          session.accessToken,
        );

      assert.equal(codeRequest.httpStatus, 200);

      await setKnownDeletionCode(
        citizen.id,
        correctCode,
      );

      for (
        let attempt = 1;
        attempt <=
          CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS;
        attempt += 1
      ) {
        const result = await api(
          "/api/me/account-deletion/confirm",
          jsonOptions(
            "POST",
            session.accessToken,
            {
              code: "000000",
            },
          ),
        );

        assert.equal(
          result.httpStatus,
          attempt <
            CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS
            ? 400
            : 429,
          JSON.stringify(result.body),
        );
        assert.match(
          result.headers.get("cache-control") ?? "",
          /no-store/i,
        );
      }

      const persistedAttempts =
        await prisma.citizenAccountDeletion.findUniqueOrThrow({
          where: {
            userId: citizen.id,
          },
          select: {
            attempts: true,
          },
        });

      assert.equal(
        persistedAttempts.attempts,
        CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS,
      );

      const blockedCorrectCode = await api(
        "/api/me/account-deletion/confirm",
        jsonOptions(
          "POST",
          session.accessToken,
          {
            code: correctCode,
          },
        ),
      );

      assert.equal(
        blockedCorrectCode.httpStatus,
        429,
      );

      await prisma.citizenAccountDeletion.update({
        where: {
          userId: citizen.id,
        },
        data: {
          resendAvailableAt: new Date(
            Date.now() - 1000,
          ),
        },
      });

      const newCodeRequest =
        await requestDeletionCode(
          session.accessToken,
        );

      assert.equal(
        newCodeRequest.httpStatus,
        200,
        JSON.stringify(newCodeRequest.body),
      );

      const resetDeletion =
        await prisma.citizenAccountDeletion.findUniqueOrThrow({
          where: {
            userId: citizen.id,
          },
          select: {
            attempts: true,
            codeHash: true,
          },
        });

      assert.equal(resetDeletion.attempts, 0);
      assert.match(
        resetDeletion.codeHash ?? "",
        /^[a-f0-9]{64}$/,
      );
    });

    it("bloqueia a conta, revoga sessões e permite reativação de uso único", async () => {
      const citizen = await createCitizen();
      const session = await loginMobile(citizen);
      const confirmationCode = "193746";
      const reactivationToken = "a".repeat(64);

      assert.equal(
        (
          await requestDeletionCode(
            session.accessToken,
          )
        ).httpStatus,
        200,
      );

      await setKnownDeletionCode(
        citizen.id,
        confirmationCode,
      );

      const confirmation = await api(
        "/api/me/account-deletion/confirm",
        jsonOptions(
          "POST",
          session.accessToken,
          {
            code: confirmationCode,
          },
        ),
      );

      assert.equal(
        confirmation.httpStatus,
        200,
        JSON.stringify(confirmation.body),
      );
      assert.match(
        confirmation.headers.get("cache-control") ?? "",
        /no-store/i,
      );
      assert.equal(
        confirmation.body.recoveryPeriodDays,
        7,
      );

      const scheduledFor = new Date(
        confirmation.body.scheduledFor,
      );

      assert.ok(
        scheduledFor.getTime() >
          Date.now() +
            6 * 24 * 60 * 60 * 1000,
      );

      const blockedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            accountStatus: true,
            sessionVersion: true,
          },
        });

      assert.equal(
        blockedUser.accountStatus,
        UserAccountStatus.DELETION_PENDING,
      );
      assert.equal(blockedUser.sessionVersion, 1);

      const scheduledDeletion =
        await prisma.citizenAccountDeletion.findUniqueOrThrow({
          where: {
            userId: citizen.id,
          },
        });

      assert.equal(
        scheduledDeletion.status,
        CitizenAccountDeletionStatus.SCHEDULED,
      );
      assert.equal(scheduledDeletion.codeHash, null);
      assert.equal(scheduledDeletion.codeExpiresAt, null);
      assert.match(
        scheduledDeletion.reactivationTokenHash ?? "",
        /^[a-f0-9]{64}$/,
      );

      const activeRefreshTokens =
        await prisma.refreshToken.count({
          where: {
            userId: citizen.id,
            revokedAt: null,
          },
        });

      assert.equal(activeRefreshTokens, 0);

      const oldAccess = await api("/api/me", {
        headers: authHeaders(session.accessToken),
      });

      assert.equal(oldAccess.httpStatus, 401);

      const oldRefresh = await api(
        "/api/auth/mobile/refresh",
        jsonOptions("POST", undefined, {
          refreshToken: session.refreshToken,
        }),
      );

      assert.equal(oldRefresh.httpStatus, 401);

      const blockedLogin = await api(
        "/api/auth/mobile/login",
        jsonOptions("POST", undefined, {
          email: citizen.email,
          password: citizen.password,
        }),
      );

      assert.equal(blockedLogin.httpStatus, 403);

      await prisma.citizenAccountDeletion.update({
        where: {
          userId: citizen.id,
        },
        data: {
          reactivationTokenHash:
            hashCitizenAccountReactivationToken(
              reactivationToken,
            ),
        },
      });

      const reactivation = await api(
        "/api/auth/account-reactivation",
        jsonOptions("POST", undefined, {
          token: reactivationToken,
        }),
      );

      assert.equal(
        reactivation.httpStatus,
        200,
        JSON.stringify(reactivation.body),
      );
      assert.match(
        reactivation.headers.get("cache-control") ?? "",
        /no-store/i,
      );

      const reactivatedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            accountStatus: true,
            sessionVersion: true,
          },
        });

      assert.equal(
        reactivatedUser.accountStatus,
        UserAccountStatus.ACTIVE,
      );
      assert.equal(reactivatedUser.sessionVersion, 2);
      assert.equal(
        await prisma.citizenAccountDeletion.count({
          where: {
            userId: citizen.id,
          },
        }),
        0,
      );
      assert.equal(
        await prisma.refreshToken.count({
          where: {
            userId: citizen.id,
          },
        }),
        0,
      );

      const tokenReplay = await api(
        "/api/auth/account-reactivation",
        jsonOptions("POST", undefined, {
          token: reactivationToken,
        }),
      );

      assert.equal(tokenReplay.httpStatus, 400);
      assert.match(
        tokenReplay.headers.get("cache-control") ?? "",
        /no-store/i,
      );

      const staleAccessAfterReactivation =
        await api("/api/me", {
          headers: authHeaders(
            session.accessToken,
          ),
        });

      assert.equal(
        staleAccessAfterReactivation.httpStatus,
        401,
      );

      await loginMobile(citizen);
    });

    it("aceita somente uma confirmação concorrente", async () => {
      const citizen = await createCitizen();
      const session = await loginMobile(citizen);
      const confirmationCode = "624815";

      assert.equal(
        (
          await requestDeletionCode(
            session.accessToken,
          )
        ).httpStatus,
        200,
      );

      await setKnownDeletionCode(
        citizen.id,
        confirmationCode,
      );

      const confirm = () =>
        api(
          "/api/me/account-deletion/confirm",
          jsonOptions(
            "POST",
            session.accessToken,
            {
              code: confirmationCode,
            },
          ),
        );

      const results = await Promise.all([
        confirm(),
        confirm(),
      ]);
      const statuses = results.map(
        (result) => result.httpStatus,
      );

      assert.equal(
        statuses.filter((status) => status === 200)
          .length,
        1,
        JSON.stringify(results.map((result) => result.body)),
      );

      const rejectedStatus = statuses.find(
        (status) => status !== 200,
      );

      assert.ok(
        rejectedStatus !== undefined &&
          [401, 403, 409].includes(
            rejectedStatus,
          ),
        JSON.stringify(statuses),
      );

      const user =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            accountStatus: true,
            sessionVersion: true,
          },
        });

      assert.equal(
        user.accountStatus,
        UserAccountStatus.DELETION_PENDING,
      );
      assert.equal(user.sessionVersion, 1);
    });

    it("recusa reativação expirada e elimina somente os dados pessoais vencidos", async () => {
      const citizen = await createCitizen();
      const reactivationToken = "b".repeat(64);
      const pastDate = new Date(
        Date.now() - 60 * 1000,
      );

      await prisma.citizenAddress.create({
        data: {
          userId: citizen.id,
          label: "Residência",
          street: "Rua da Exclusão",
          number: "7",
          district: "Centro",
          city: "Cidade Teste",
          state: "GO",
          zipCode: "74000000",
        },
      });

      await prisma.refreshToken.create({
        data: {
          userId: citizen.id,
          tokenHash:
            hashCitizenAccountReactivationToken(
              "refresh-fixture",
            ),
          expiresAt: new Date(
            Date.now() + 24 * 60 * 60 * 1000,
          ),
        },
      });

      const serviceRequest =
        await prisma.serviceRequest.create({
          data: {
            description:
              "Teste exclusão de conta com preservação",
            latitude: -16.6869,
            longitude: -49.2648,
            street: "Rua da Solicitação",
            district: "Centro",
            city: "Cidade Teste",
            state: "GO",
            status:
              ServiceRequestStatus.RECEIVED,
            citizenId: citizen.id,
          },
        });

      createdRequestIds.push(serviceRequest.id);

      const history =
        await prisma.serviceRequestHistory.create({
          data: {
            serviceRequestId: serviceRequest.id,
            oldStatus: null,
            newStatus:
              ServiceRequestStatus.RECEIVED,
            note:
              "Histórico preservado após exclusão do cidadão",
            changedById: citizen.id,
          },
        });

      await prisma.user.update({
        where: {
          id: citizen.id,
        },
        data: {
          accountStatus:
            UserAccountStatus.DELETION_PENDING,
          sessionVersion: {
            increment: 1,
          },
        },
      });

      await prisma.citizenAccountDeletion.create({
        data: {
          userId: citizen.id,
          status:
            CitizenAccountDeletionStatus.SCHEDULED,
          confirmedAt: new Date(
            Date.now() - 8 * 24 * 60 * 60 * 1000,
          ),
          scheduledFor: pastDate,
          reactivationTokenHash:
            hashCitizenAccountReactivationToken(
              reactivationToken,
            ),
          reactivationExpiresAt: pastDate,
        },
      });

      const expiredReactivation = await api(
        "/api/auth/account-reactivation",
        jsonOptions("POST", undefined, {
          token: reactivationToken,
        }),
      );

      assert.equal(
        expiredReactivation.httpStatus,
        400,
        JSON.stringify(expiredReactivation.body),
      );
      assert.match(
        expiredReactivation.headers.get(
          "cache-control",
        ) ?? "",
        /no-store/i,
      );

      const deletionResult =
        await deleteDueCitizenAccounts();

      assert.deepEqual(deletionResult, {
        deletedCount: 1,
        failedCount: 0,
      });

      assert.equal(
        await prisma.user.findUnique({
          where: {
            id: citizen.id,
          },
        }),
        null,
      );
      assert.equal(
        await prisma.citizenAccountDeletion.count({
          where: {
            userId: citizen.id,
          },
        }),
        0,
      );
      assert.equal(
        await prisma.citizenAddress.count({
          where: {
            userId: citizen.id,
          },
        }),
        0,
      );
      assert.equal(
        await prisma.refreshToken.count({
          where: {
            userId: citizen.id,
          },
        }),
        0,
      );

      const preservedRequest =
        await prisma.serviceRequest.findUniqueOrThrow({
          where: {
            id: serviceRequest.id,
          },
          select: {
            citizenId: true,
            description: true,
          },
        });

      assert.equal(preservedRequest.citizenId, null);
      assert.equal(
        preservedRequest.description,
        "Teste exclusão de conta com preservação",
      );

      const preservedHistory =
        await prisma.serviceRequestHistory.findUniqueOrThrow({
          where: {
            id: history.id,
          },
          select: {
            changedById: true,
            note: true,
          },
        });

      assert.equal(
        preservedHistory.changedById,
        null,
      );
      assert.equal(
        preservedHistory.note,
        "Histórico preservado após exclusão do cidadão",
      );
    });
  },
);
