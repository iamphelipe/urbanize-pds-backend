import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import {
  AuthProvider,
  SocialAuthFlow,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";

import { app } from "../src/app";
import { env } from "../src/config/env";
import { swaggerSpec } from "../src/config/swagger";
import { prisma } from "../src/lib/prisma";
import {
  EMAIL_VERIFICATION_MAX_ATTEMPTS,
  hashEmailVerificationCode,
} from "../src/utils/emailVerificationCode";
import { hashPassword } from "../src/utils/hash";
import {
  generateSocialAuthContinuationToken,
  hashSocialAuthContinuationToken,
  hashSocialAuthLinkCode,
} from "../src/utils/socialAuthSecurity";

interface Credentials {
  id: string;
  email: string;
  cpf: string;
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

const fixtureEmailPrefix = "citizen-email-change.";
const fixturePassword = "EmailChangeSegura@123";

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
  method: "POST" | "PATCH",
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

function nextSuffix() {
  fixtureSequence += 1;

  return fixtureSequence.toString().padStart(3, "0");
}

async function createUser({
  label,
  email,
  role = UserRole.CITIZEN,
  emailVerifiedAt = new Date(),
}: {
  label: string;
  email?: string;
  role?: UserRole;
  emailVerifiedAt?: Date | null;
}): Promise<Credentials> {
  const suffix = nextSuffix();
  const normalizedLabel = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".");
  const userEmail =
    email ??
    `${fixtureEmailPrefix}${normalizedLabel}.${suffix}@test.local`;
  const cpf = `39900000${suffix}`;

  const user = await prisma.user.create({
    data: {
      name: `Citizen Email Change ${label} ${suffix}`,
      email: userEmail,
      cpf,
      password: await hashPassword(fixturePassword),
      birthDate: new Date("2000-01-15T00:00:00.000Z"),
      role,
      isActive: true,
      accountStatus: UserAccountStatus.ACTIVE,
      emailVerifiedAt:
        role === UserRole.CITIZEN ? emailVerifiedAt : null,
    },
    select: {
      id: true,
      email: true,
      cpf: true,
    },
  });

  return {
    ...user,
    cpf,
    password: fixturePassword,
  };
}

async function createCitizen(options: {
  label: string;
  email?: string;
  emailVerifiedAt?: Date | null;
}) {
  return createUser({
    ...options,
    role: UserRole.CITIZEN,
  });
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

async function requestEmailChange(
  accessToken: string,
  email: string,
) {
  return api(
    "/api/me/email-change/request-code",
    jsonOptions("POST", accessToken, { email }),
  );
}

async function confirmEmailChange(
  accessToken: string,
  code: string,
) {
  return api(
    "/api/me/email-change/confirm",
    jsonOptions("POST", accessToken, { code }),
  );
}

async function setKnownEmailChangeCode({
  userId,
  newEmail,
  code,
  attempts = 0,
  expiresAt = new Date(Date.now() + 10 * 60 * 1000),
}: {
  userId: string;
  newEmail: string;
  code: string;
  attempts?: number;
  expiresAt?: Date;
}) {
  return prisma.pendingCitizenEmailChange.update({
    where: {
      userId,
    },
    data: {
      codeHash: hashEmailVerificationCode(newEmail, code),
      attempts,
      expiresAt,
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

  await prisma.pendingCitizenEmailChange.deleteMany({
    where: {
      OR: [
        {
          newEmail: {
            startsWith: fixtureEmailPrefix,
          },
        },
        ...(userIds.length > 0
          ? [
              {
                userId: {
                  in: userIds,
                },
              },
            ]
          : []),
      ],
    },
  });

  await prisma.pendingSocialAuthentication.deleteMany({
    where: {
      OR: [
        {
          providerEmail: {
            startsWith: fixtureEmailPrefix,
          },
        },
        {
          providerSubject: {
            startsWith: fixtureEmailPrefix,
          },
        },
        ...(userIds.length > 0
          ? [
              {
                targetUserId: {
                  in: userIds,
                },
              },
            ]
          : []),
      ],
    },
  });

  if (userIds.length === 0) {
    return;
  }

  await prisma.userAuthIdentity.deleteMany({
    where: {
      OR: [
        {
          userId: {
            in: userIds,
          },
        },
        {
          providerSubject: {
            startsWith: fixtureEmailPrefix,
          },
        },
      ],
    },
  });

  await prisma.refreshToken.deleteMany({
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
  assert.equal(env.MAIL_TRANSPORT, "noop");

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

describe("troca de e-mail da equipe no painel", { concurrency: false }, () => {
  let municipalityId: string;
  let departmentId: string;

  before(async () => {
    const municipality = await prisma.municipality.create({ data: { name: "Equipe troca de e-mail", state: "GO" } });
    municipalityId = municipality.id;
    const department = await prisma.department.create({ data: { name: "Obras", municipalityId } });
    departmentId = department.id;
  });

  after(async () => {
    if (departmentId) {
      await prisma.user.updateMany({
        where: { departmentId },
        data: { departmentId: null, municipalityId: null },
      });
      await prisma.department.delete({ where: { id: departmentId } });
    }
    if (municipalityId) await prisma.municipality.delete({ where: { id: municipalityId } });
  });

  async function loginWeb(email: string, password: string) {
    return api("/api/auth/login", jsonOptions("POST", undefined, { email, password }));
  }

  it("exige senha, os dois códigos e novo login; preserva o perfil do executor", async () => {
    const staff = await createUser({ label: "executor-email", role: UserRole.EXECUTOR });
    await prisma.user.update({ where: { id: staff.id }, data: { municipalityId, departmentId } });
    const login = await loginWeb(staff.email, staff.password);
    assert.equal(login.httpStatus, 200, JSON.stringify(login.body));
    const token = login.body.token;
    const email = `${fixtureEmailPrefix}novo-executor@test.local`;
    const request = (body: unknown) => api("/api/me/staff-email-change/request-code", jsonOptions("POST", token, body));
    const confirm = (body: unknown) => api("/api/me/staff-email-change/confirm", jsonOptions("POST", token, body));

    assert.equal((await request({ email })).httpStatus, 400);
    assert.equal((await request({ email, currentPassword: "senha errada" })).httpStatus, 403);
    assert.equal(await prisma.pendingCitizenEmailChange.count({ where: { userId: staff.id } }), 0);
    assert.equal((await request({ email, currentPassword: staff.password })).httpStatus, 200);
    const oldCode = "028194";
    const newCode = "419832";
    await setKnownEmailChangeCode({ userId: staff.id, newEmail: email, code: `${oldCode}:${newCode}` });
    assert.equal((await confirm({ code: newCode })).httpStatus, 400);
    assert.equal((await confirm({ code: newCode, currentEmailCode: "000000" })).httpStatus, 400);
    assert.equal((await confirm({ code: "000000", currentEmailCode: oldCode })).httpStatus, 400);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).email, staff.email);

    const changed = await confirm({ code: newCode, currentEmailCode: oldCode });
    assert.equal(changed.httpStatus, 200, JSON.stringify(changed.body));
    assert.match(changed.headers.get("cache-control") ?? "", /no-store/);
    const saved = await prisma.user.findUniqueOrThrow({ where: { id: staff.id } });
    assert.equal(saved.email, email);
    assert.equal(saved.role, UserRole.EXECUTOR);
    assert.equal(saved.municipalityId, municipalityId);
    assert.equal(saved.departmentId, departmentId);
    assert.equal(saved.sessionVersion, 1);
    assert.equal(await prisma.refreshToken.count({ where: { userId: staff.id, revokedAt: null } }), 0);
    assert.equal(await prisma.pendingCitizenEmailChange.count({ where: { userId: staff.id } }), 0);
    assert.equal((await api("/api/me", { headers: authHeaders(token) })).httpStatus, 401);
    assert.equal((await loginWeb(staff.email, staff.password)).httpStatus, 401);
    assert.equal((await loginWeb(email, staff.password)).httpStatus, 200);
  });

  it("mantém a conta administrativa acadêmica fora da troca de e-mail", async () => {
    const admin = await createUser({ label: "admin-email", role: UserRole.ADMIN });
    const login = await loginWeb(admin.email, admin.password);
    assert.equal(login.httpStatus, 200);
    const result = await api("/api/me/staff-email-change/request-code", jsonOptions("POST", login.body.token, {
      email: `${fixtureEmailPrefix}admin-bloqueado@test.local`, currentPassword: admin.password,
    }));
    assert.equal(result.httpStatus, 403);
    assert.equal(await prisma.pendingCitizenEmailChange.count({ where: { userId: admin.id } }), 0);
  });
});

describe(
  "troca de e-mail do cidadao",
  { concurrency: false },
  () => {
    it("documenta os endpoints sem expor segredos", () => {
      const document = swaggerSpec as unknown as {
        paths: Record<
          string,
          Record<string, Record<string, unknown>>
        >;
      };

      const requestCode =
        document.paths[
          "/me/email-change/request-code"
        ]?.post;
      const confirm =
        document.paths["/me/email-change/confirm"]
          ?.post;

      assert.ok(requestCode);
      assert.ok(confirm);

      for (const operation of [requestCode, confirm]) {
        assert.deepEqual(operation.security, [
          { bearerAuth: [] },
        ]);
        assert.deepEqual(operation["x-roles"], [
          "CITIZEN",
        ]);
      }

      const serializedSpec = JSON.stringify(swaggerSpec);

      assert.doesNotMatch(
        serializedSpec,
        /EMAIL_VERIFICATION_SECRET|RESEND_API_KEY/i,
      );
    });

    it("mantem CPF e e-mail fora do PATCH /me", async () => {
      const citizen = await createCitizen({
        label: "patch-me",
      });
      const session = await loginMobile(citizen);

      const cpfAttempt = await api(
        "/api/me",
        jsonOptions("PATCH", session.accessToken, {
          cpf: "39999999999",
        }),
      );

      assert.equal(
        cpfAttempt.httpStatus,
        400,
        JSON.stringify(cpfAttempt.body),
      );

      const emailAttempt = await api(
        "/api/me",
        jsonOptions("PATCH", session.accessToken, {
          email:
            `${fixtureEmailPrefix}patch.blocked@test.local`,
        }),
      );

      assert.equal(
        emailAttempt.httpStatus,
        400,
        JSON.stringify(emailAttempt.body),
      );

      const nameUpdate = await api(
        "/api/me",
        jsonOptions("PATCH", session.accessToken, {
          name: "Perfil Atualizado Email Change",
        }),
      );

      assert.equal(
        nameUpdate.httpStatus,
        200,
        JSON.stringify(nameUpdate.body),
      );
      assert.equal(
        nameUpdate.body.user.name,
        "Perfil Atualizado Email Change",
      );

      const persistedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            name: true,
            email: true,
            cpf: true,
          },
        });

      assert.deepEqual(persistedUser, {
        name: "Perfil Atualizado Email Change",
        email: citizen.email,
        cpf: citizen.cpf,
      });
    });

    it("solicita codigo, normaliza e respeita cooldown e conflitos", async () => {
      const citizen = await createCitizen({
        label: "request-code",
      });
      const otherCitizen = await createCitizen({
        label: "request-conflict",
      });
      const session = await loginMobile(citizen);
      const newEmail =
        `${fixtureEmailPrefix}request.new.${nextSuffix()}@test.local`;

      const requestCode = await requestEmailChange(
        session.accessToken,
        `  ${newEmail.toUpperCase()}  `,
      );

      assert.equal(
        requestCode.httpStatus,
        200,
        JSON.stringify(requestCode.body),
      );
      assert.match(
        requestCode.headers.get("cache-control") ?? "",
        /no-store/i,
      );
      assert.equal(requestCode.body.email, newEmail);
      assert.equal(requestCode.body.expiresInSeconds, 600);
      assert.equal(
        requestCode.body.resendAvailableInSeconds,
        60,
      );

      const pending =
        await prisma.pendingCitizenEmailChange.findUnique({
          where: {
            userId: citizen.id,
          },
        });

      assert.ok(pending);
      assert.equal(pending.newEmail, newEmail);
      assert.match(pending.codeHash, /^[a-f0-9]{64}$/);
      assert.equal(pending.attempts, 0);

      const userAfterRequest =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            email: true,
          },
        });

      assert.equal(userAfterRequest.email, citizen.email);

      const immediateRequest = await requestEmailChange(
        session.accessToken,
        newEmail,
      );

      assert.equal(
        immediateRequest.httpStatus,
        429,
        JSON.stringify(immediateRequest.body),
      );

      const sameCurrentEmail = await requestEmailChange(
        session.accessToken,
        citizen.email,
      );

      assert.equal(
        sameCurrentEmail.httpStatus,
        400,
        JSON.stringify(sameCurrentEmail.body),
      );

      const existingEmail = await requestEmailChange(
        session.accessToken,
        otherCitizen.email,
      );

      assert.equal(
        existingEmail.httpStatus,
        409,
        JSON.stringify(existingEmail.body),
      );
    });

    it("incrementa tentativas, recusa codigo expirado e bloqueia no limite", async () => {
      const wrongCodeCitizen = await createCitizen({
        label: "wrong-code",
      });
      const wrongCodeSession =
        await loginMobile(wrongCodeCitizen);
      const wrongCodeEmail =
        `${fixtureEmailPrefix}wrong.new.${nextSuffix()}@test.local`;
      const correctWrongCode = "123456";

      assert.equal(
        (
          await requestEmailChange(
            wrongCodeSession.accessToken,
            wrongCodeEmail,
          )
        ).httpStatus,
        200,
      );

      await setKnownEmailChangeCode({
        userId: wrongCodeCitizen.id,
        newEmail: wrongCodeEmail,
        code: correctWrongCode,
      });

      const wrongCode = await confirmEmailChange(
        wrongCodeSession.accessToken,
        "000000",
      );

      assert.equal(
        wrongCode.httpStatus,
        400,
        JSON.stringify(wrongCode.body),
      );

      const afterWrongCode =
        await prisma.pendingCitizenEmailChange.findUniqueOrThrow(
          {
            where: {
              userId: wrongCodeCitizen.id,
            },
            select: {
              attempts: true,
            },
          },
        );

      assert.equal(afterWrongCode.attempts, 1);

      const expiredCitizen = await createCitizen({
        label: "expired-code",
      });
      const expiredSession =
        await loginMobile(expiredCitizen);
      const expiredEmail =
        `${fixtureEmailPrefix}expired.new.${nextSuffix()}@test.local`;
      const expiredCode = "234567";

      assert.equal(
        (
          await requestEmailChange(
            expiredSession.accessToken,
            expiredEmail,
          )
        ).httpStatus,
        200,
      );

      await setKnownEmailChangeCode({
        userId: expiredCitizen.id,
        newEmail: expiredEmail,
        code: expiredCode,
        expiresAt: new Date(Date.now() - 1000),
      });

      const expiredConfirmation =
        await confirmEmailChange(
          expiredSession.accessToken,
          expiredCode,
        );

      assert.equal(
        expiredConfirmation.httpStatus,
        400,
        JSON.stringify(expiredConfirmation.body),
      );

      const expiredUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: expiredCitizen.id,
          },
          select: {
            email: true,
          },
        });

      assert.equal(expiredUser.email, expiredCitizen.email);

      const blockedCitizen = await createCitizen({
        label: "blocked-code",
      });
      const blockedSession =
        await loginMobile(blockedCitizen);
      const blockedEmail =
        `${fixtureEmailPrefix}blocked.new.${nextSuffix()}@test.local`;
      const blockedCode = "345678";

      assert.equal(
        (
          await requestEmailChange(
            blockedSession.accessToken,
            blockedEmail,
          )
        ).httpStatus,
        200,
      );

      await setKnownEmailChangeCode({
        userId: blockedCitizen.id,
        newEmail: blockedEmail,
        code: blockedCode,
      });

      for (
        let attempt = 1;
        attempt <= EMAIL_VERIFICATION_MAX_ATTEMPTS;
        attempt += 1
      ) {
        const result = await confirmEmailChange(
          blockedSession.accessToken,
          "111111",
        );

        assert.equal(
          result.httpStatus,
          attempt < EMAIL_VERIFICATION_MAX_ATTEMPTS
            ? 400
            : 429,
          JSON.stringify(result.body),
        );
      }

      const blockedCorrectCode =
        await confirmEmailChange(
          blockedSession.accessToken,
          blockedCode,
        );

      assert.equal(blockedCorrectCode.httpStatus, 429);

      const blockedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: blockedCitizen.id,
          },
          select: {
            email: true,
          },
        });

      assert.equal(blockedUser.email, blockedCitizen.email);
    });

    it("confirma codigo com trim sem invalidar a sessao atual", async () => {
      const previousVerifiedAt = new Date(
        "2025-01-01T00:00:00.000Z",
      );
      const citizen = await createCitizen({
        label: "confirm",
        emailVerifiedAt: previousVerifiedAt,
      });
      const session = await loginMobile(citizen);
      const newEmail =
        `${fixtureEmailPrefix}confirm.new.${nextSuffix()}@test.local`;
      const confirmationCode = "456789";

      assert.equal(
        (
          await requestEmailChange(
            session.accessToken,
            newEmail,
          )
        ).httpStatus,
        200,
      );

      await setKnownEmailChangeCode({
        userId: citizen.id,
        newEmail,
        code: confirmationCode,
      });

      const confirmation = await confirmEmailChange(
        session.accessToken,
        `  ${confirmationCode}  `,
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
      assert.equal(confirmation.body.email, newEmail);

      const userAfterConfirmation =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            email: true,
            emailVerifiedAt: true,
            sessionVersion: true,
          },
        });

      assert.equal(userAfterConfirmation.email, newEmail);
      assert.ok(userAfterConfirmation.emailVerifiedAt);
      assert.ok(
        userAfterConfirmation.emailVerifiedAt > previousVerifiedAt,
      );
      assert.equal(userAfterConfirmation.sessionVersion, 0);

      assert.equal(
        await prisma.pendingCitizenEmailChange.count({
          where: {
            userId: citizen.id,
          },
        }),
        0,
      );

      const profileWithOldAccessToken = await api("/api/me", {
        headers: authHeaders(session.accessToken),
      });

      assert.equal(
        profileWithOldAccessToken.httpStatus,
        200,
        JSON.stringify(profileWithOldAccessToken.body),
      );
      assert.equal(
        profileWithOldAccessToken.body.user.email,
        newEmail,
      );
    });

    it("preserva identidade Google e remove autenticacao social pendente", async () => {
      const citizen = await createCitizen({
        label: "google",
      });
      const session = await loginMobile(citizen);
      const identitySubject =
        `${fixtureEmailPrefix}google-linked-${nextSuffix()}`;
      const pendingSubject =
        `${fixtureEmailPrefix}google-pending-${nextSuffix()}`;
      const pendingContinuationToken =
        generateSocialAuthContinuationToken();
      const pendingLinkCode = "567890";
      const newEmail =
        `${fixtureEmailPrefix}google.new.${nextSuffix()}@test.local`;
      const confirmationCode = "678901";

      await prisma.userAuthIdentity.create({
        data: {
          provider: AuthProvider.GOOGLE,
          providerSubject: identitySubject,
          providerEmail: citizen.email,
          userId: citizen.id,
        },
      });

      const pendingSocialAuthentication =
        await prisma.pendingSocialAuthentication.create({
          data: {
            provider: AuthProvider.GOOGLE,
            providerSubject: pendingSubject,
            providerEmail: citizen.email,
            providerName: "Pending Google Link",
            flow: SocialAuthFlow.ACCOUNT_LINK,
            continuationTokenHash:
              hashSocialAuthContinuationToken(
                pendingContinuationToken,
              ),
            verificationCodeHash: hashSocialAuthLinkCode(
              AuthProvider.GOOGLE,
              pendingSubject,
              citizen.email,
              pendingLinkCode,
            ),
            attempts: 0,
            expiresAt: new Date(
              Date.now() + 10 * 60 * 1000,
            ),
            resendAvailableAt: new Date(
              Date.now() + 60 * 1000,
            ),
            targetUserId: citizen.id,
          },
        });

      assert.equal(
        (
          await requestEmailChange(
            session.accessToken,
            newEmail,
          )
        ).httpStatus,
        200,
      );

      await setKnownEmailChangeCode({
        userId: citizen.id,
        newEmail,
        code: confirmationCode,
      });

      const confirmation = await confirmEmailChange(
        session.accessToken,
        confirmationCode,
      );

      assert.equal(
        confirmation.httpStatus,
        200,
        JSON.stringify(confirmation.body),
      );

      const identity =
        await prisma.userAuthIdentity.findUniqueOrThrow({
          where: {
            provider_providerSubject: {
              provider: AuthProvider.GOOGLE,
              providerSubject: identitySubject,
            },
          },
        });

      assert.equal(identity.userId, citizen.id);
      assert.equal(identity.providerSubject, identitySubject);
      assert.equal(identity.providerEmail, citizen.email);

      assert.equal(
        await prisma.pendingSocialAuthentication.count({
          where: {
            id: pendingSocialAuthentication.id,
          },
        }),
        0,
      );
      assert.equal(
        await prisma.pendingSocialAuthentication.count({
          where: {
            targetUserId: citizen.id,
          },
        }),
        0,
      );
    });

    it("mantem pedido pendente quando surge conflito tardio", async () => {
      const citizen = await createCitizen({
        label: "late-conflict",
      });
      const session = await loginMobile(citizen);
      const newEmail =
        `${fixtureEmailPrefix}late.conflict.${nextSuffix()}@test.local`;
      const confirmationCode = "789012";

      assert.equal(
        (
          await requestEmailChange(
            session.accessToken,
            newEmail,
          )
        ).httpStatus,
        200,
      );

      await setKnownEmailChangeCode({
        userId: citizen.id,
        newEmail,
        code: confirmationCode,
      });

      await createCitizen({
        label: "late-conflict-owner",
        email: newEmail,
      });

      const confirmation = await confirmEmailChange(
        session.accessToken,
        confirmationCode,
      );

      assert.equal(
        confirmation.httpStatus,
        409,
        JSON.stringify(confirmation.body),
      );

      const userAfterConflict =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: citizen.id,
          },
          select: {
            email: true,
          },
        });

      assert.equal(userAfterConflict.email, citizen.email);
      assert.equal(
        await prisma.pendingCitizenEmailChange.count({
          where: {
            userId: citizen.id,
          },
        }),
        1,
      );
    });

    it("bloqueia usuario autenticado nao cidadao", async () => {
      const admin = await createUser({
        label: "admin-authz",
        role: UserRole.ADMIN,
      });
      const session = await loginMobile(admin);

      const requestCode = await requestEmailChange(
        session.accessToken,
        `${fixtureEmailPrefix}admin.new.${nextSuffix()}@test.local`,
      );

      assert.equal(
        requestCode.httpStatus,
        403,
        JSON.stringify(requestCode.body),
      );

      const confirmation = await confirmEmailChange(
        session.accessToken,
        "123456",
      );

      assert.equal(
        confirmation.httpStatus,
        403,
        JSON.stringify(confirmation.body),
      );
    });
  },
);
