import { cpfFixture } from "./cpfFixture";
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
import { prisma } from "../src/lib/prisma";
import { swaggerSpec } from "../src/config/swagger";
import { startGoogleAuthentication } from "../src/services/socialAuthService";
import type { VerifiedGoogleIdentity } from "../src/services/googleIdentityService";
import {
  generateSocialAuthContinuationToken,
  hashSocialAuthContinuationToken,
  hashSocialAuthLinkCode,
  matchesSocialAuthContinuationToken,
  matchesSocialAuthLinkCode,
  SOCIAL_AUTH_MAX_ATTEMPTS,
} from "../src/utils/socialAuthSecurity";
import { hashPassword } from "../src/utils/hash";

interface ApiResult {
  httpStatus: number;
  body: any;
  headers: Headers;
}

interface GoogleFixture {
  identity: VerifiedGoogleIdentity;
  cpf: string;
}

interface ExistingCitizenOptions {
  emailVerified?: boolean;
  isActive?: boolean;
  accountStatus?: UserAccountStatus;
}

let server: Server | undefined;
let baseUrl = "";
let fixtureSequence = 0;

const fixtureEmailPrefix = "google-auth.";
const fixturePassword = "GoogleSegura@12345";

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

function jsonOptions(method: "POST", body: unknown): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  };
}

function createFixture(label: string): GoogleFixture {
  fixtureSequence += 1;

  const suffix = fixtureSequence.toString().padStart(3, "0");

  return {
    identity: {
      subject: `google-sub-${label}-${suffix}`,
      email: `${fixtureEmailPrefix}${label}.${suffix}@test.local`,
      name: `Cidadão Google ${suffix}`,
    },
    cpf: cpfFixture(`299000${suffix}`),
  };
}

async function startForFixture(fixture: GoogleFixture) {
  return startGoogleAuthentication(
    "test-id-token",
    async () => fixture.identity,
  );
}

async function createExistingCitizen(
  fixture: GoogleFixture,
  options: ExistingCitizenOptions = {},
) {
  return prisma.user.create({
    data: {
      name: fixture.identity.name ?? "Cidadão Google",
      email: fixture.identity.email,
      cpf: fixture.cpf,
      password: await hashPassword(fixturePassword),
      birthDate: new Date("2000-01-15T00:00:00.000Z"),
      role: UserRole.CITIZEN,
      isActive: options.isActive ?? true,
      accountStatus: options.accountStatus ?? UserAccountStatus.ACTIVE,
      emailVerifiedAt: options.emailVerified === false ? null : new Date(),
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
  await prisma.pendingSocialAuthentication.deleteMany({
    where: {
      providerEmail: {
        startsWith: fixtureEmailPrefix,
      },
    },
  });

  await prisma.pendingCitizenRegistration.deleteMany({
    where: {
      email: {
        startsWith: fixtureEmailPrefix,
      },
    },
  });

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

  await prisma.userAuthIdentity.deleteMany({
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
    const candidate = app.listen(0, "127.0.0.1", () => {
      resolve(candidate);
    });

    candidate.once("error", reject);
  });

  const address = server.address();

  assert.ok(address && typeof address !== "string");

  baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;
});

after(async () => {
  await closeServer();

  try {
    await cleanupFixtures();
  } finally {
    await prisma.$disconnect();
  }
});

describe("autenticação Google do cidadão", { concurrency: false }, () => {
  it("documenta os quatro fluxos Google sem expor credenciais ou segredos", () => {
    type OpenApiRequestProperty = {
      writeOnly?: boolean;
      example?: unknown;
    };

    type OpenApiOperation = {
      security?: unknown[];
      requestBody?: {
        content?: Record<
          string,
          {
            schema?: {
              properties?: Record<string, OpenApiRequestProperty>;
            };
          }
        >;
      };
      responses?: Record<string, unknown>;
    };

    const document = swaggerSpec as unknown as {
      paths: Record<
        string,
        {
          post?: OpenApiOperation;
        }
      >;
    };

    const authenticate = document.paths["/auth/mobile/google"]?.post;

    const completeRegistration =
      document.paths["/auth/mobile/google/complete-registration"]?.post;

    const verifyLink = document.paths["/auth/mobile/google/verify-link"]?.post;

    const resendLinkCode =
      document.paths["/auth/mobile/google/resend-link-code"]?.post;

    assert.ok(authenticate);
    assert.ok(completeRegistration);
    assert.ok(verifyLink);
    assert.ok(resendLinkCode);

    const operations = [
      authenticate,
      completeRegistration,
      verifyLink,
      resendLinkCode,
    ];

    for (const operation of operations) {
      assert.deepEqual(operation.security, []);
    }

    assert.ok(authenticate.responses?.["200"]);
    assert.ok(authenticate.responses?.["202"]);
    assert.ok(completeRegistration.responses?.["201"]);
    assert.ok(verifyLink.responses?.["200"]);
    assert.ok(resendLinkCode.responses?.["200"]);

    const getRequestProperties = (operation: OpenApiOperation) =>
      operation.requestBody?.content?.["application/json"]?.schema
        ?.properties ?? {};

    const authenticationProperties = getRequestProperties(authenticate);

    const registrationProperties = getRequestProperties(completeRegistration);

    const verificationProperties = getRequestProperties(verifyLink);

    const resendProperties = getRequestProperties(resendLinkCode);

    assert.equal(authenticationProperties.idToken?.writeOnly, true);

    assert.equal(registrationProperties.continuationToken?.writeOnly, true);

    assert.equal(verificationProperties.continuationToken?.writeOnly, true);

    assert.equal(verificationProperties.code?.writeOnly, true);

    assert.equal(resendProperties.continuationToken?.writeOnly, true);

    assert.equal("example" in (authenticationProperties.idToken ?? {}), false);

    assert.equal("example" in (verificationProperties.code ?? {}), false);

    const serializedResponses = JSON.stringify({
      authenticate: authenticate.responses,
      completeRegistration: completeRegistration.responses,
      verifyLink: verifyLink.responses,
      resendLinkCode: resendLinkCode.responses,
    });

    assert.doesNotMatch(
      serializedResponses,
      /idToken|continuationTokenHash|verificationCodeHash|providerSubject|"code"/i,
    );

    const serializedOperations = JSON.stringify(operations);

    assert.doesNotMatch(
      serializedOperations,
      /SOCIAL_AUTH_SECRET|GOOGLE_AUTH_CLIENT_ID|RESEND_API_KEY/i,
    );
  });
  it("protege tokens e códigos sociais com hash e comparação segura", () => {
    const token = generateSocialAuthContinuationToken();

    const tokenHash = hashSocialAuthContinuationToken(token);

    assert.match(token, /^[a-f0-9]{64}$/);
    assert.match(tokenHash, /^[a-f0-9]{64}$/);
    assert.notEqual(token, tokenHash);

    assert.equal(matchesSocialAuthContinuationToken(token, tokenHash), true);

    assert.equal(
      matchesSocialAuthContinuationToken("a".repeat(64), tokenHash),
      false,
    );

    const code = "483921";
    const codeHash = hashSocialAuthLinkCode(
      AuthProvider.GOOGLE,
      "google-sub-security",
      "google-auth.security@test.local",
      code,
    );

    assert.match(codeHash, /^[a-f0-9]{64}$/);

    assert.equal(
      matchesSocialAuthLinkCode(
        AuthProvider.GOOGLE,
        "google-sub-security",
        "google-auth.security@test.local",
        code,
        codeHash,
      ),
      true,
    );

    assert.equal(
      matchesSocialAuthLinkCode(
        AuthProvider.GOOGLE,
        "outro-google-sub",
        "google-auth.security@test.local",
        code,
        codeHash,
      ),
      false,
    );
  });

  it("rejeita payload Google malformado sem chamar o provedor", async () => {
    const result = await api(
      "/api/auth/mobile/google",
      jsonOptions("POST", {
        idToken: "invalido",
      }),
    );

    assert.equal(result.httpStatus, 400, JSON.stringify(result.body));

    assert.match(result.headers.get("cache-control") ?? "", /no-store/i);
  });

  it("cadastra cidadão Google sem senha local e inicia sessão mobile", async () => {
    const fixture = createFixture("registration");

    const start = await startForFixture(fixture);

    if (start.nextStep !== "COMPLETE_REGISTRATION") {
      assert.fail(`Etapa inesperada: ${start.nextStep}`);
    }

    assert.match(start.continuationToken, /^[a-f0-9]{64}$/);
    assert.equal(start.profile.email, fixture.identity.email);
    assert.equal("code" in start, false);

    const pending = await prisma.pendingSocialAuthentication.findUniqueOrThrow({
      where: {
        provider_providerSubject: {
          provider: AuthProvider.GOOGLE,
          providerSubject: fixture.identity.subject,
        },
      },
    });

    assert.equal(pending.flow, SocialAuthFlow.REGISTRATION);
    assert.equal(pending.verificationCodeHash, null);
    assert.equal(pending.targetUserId, null);
    assert.notEqual(pending.continuationTokenHash, start.continuationToken);
    assert.equal(
      matchesSocialAuthContinuationToken(
        start.continuationToken,
        pending.continuationTokenHash,
      ),
      true,
    );

    const usersBefore = await prisma.user.count({
      where: {
        email: fixture.identity.email,
      },
    });

    assert.equal(usersBefore, 0);

    const registration = await api(
      "/api/auth/mobile/google/complete-registration",
      jsonOptions("POST", {
        continuationToken: start.continuationToken,
        name: fixture.identity.name,
        cpf: fixture.cpf,
        birthDate: "2000-01-15",
      }),
    );

    assert.equal(
      registration.httpStatus,
      201,
      JSON.stringify(registration.body),
    );
    assert.equal(registration.body.nextStep, "ADDRESS_SETUP");
    assert.match(registration.body.accessToken, /^.+$/);
    assert.match(registration.body.refreshToken, /^[A-Fa-f0-9]{128}$/);
    assert.equal("password" in registration.body.user, false);
    assert.match(registration.headers.get("cache-control") ?? "", /no-store/i);

    const createdUser = await prisma.user.findUniqueOrThrow({
      where: {
        email: fixture.identity.email,
      },
      include: {
        authIdentities: true,
      },
    });

    assert.equal(createdUser.password, null);
    assert.equal(createdUser.role, UserRole.CITIZEN);
    assert.ok(createdUser.emailVerifiedAt);
    assert.equal(createdUser.authIdentities.length, 1);
    assert.equal(createdUser.authIdentities[0].provider, AuthProvider.GOOGLE);
    assert.equal(
      createdUser.authIdentities[0].providerSubject,
      fixture.identity.subject,
    );

    const consumedPending = await prisma.pendingSocialAuthentication.findUnique(
      {
        where: {
          id: pending.id,
        },
      },
    );

    assert.equal(consumedPending, null);

    const passwordLogin = await api(
      "/api/auth/mobile/login",
      jsonOptions("POST", {
        email: fixture.identity.email,
        password: fixturePassword,
      }),
    );

    assert.equal(passwordLogin.httpStatus, 401);

    const refresh = await api(
      "/api/auth/mobile/refresh",
      jsonOptions("POST", {
        refreshToken: registration.body.refreshToken,
      }),
    );

    assert.equal(refresh.httpStatus, 200, JSON.stringify(refresh.body));
    assert.match(refresh.body.refreshToken, /^[A-Fa-f0-9]{128}$/);
  });

  it("vincula uma conta existente somente após confirmar o código", async () => {
    const fixture = createFixture("account-link");

    const existingUser = await createExistingCitizen(fixture, {
      emailVerified: false,
    });

    const start = await startForFixture(fixture);

    if (start.nextStep !== "VERIFY_ACCOUNT_LINK") {
      assert.fail(`Etapa inesperada: ${start.nextStep}`);
    }

    assert.match(start.continuationToken, /^[a-f0-9]{64}$/);
    assert.equal(start.email, fixture.identity.email);
    assert.equal("code" in start, false);

    const continuationTokenHash = hashSocialAuthContinuationToken(
      start.continuationToken,
    );

    const pending = await prisma.pendingSocialAuthentication.findUniqueOrThrow({
      where: {
        continuationTokenHash,
      },
    });

    assert.equal(pending.flow, SocialAuthFlow.ACCOUNT_LINK);
    assert.equal(pending.targetUserId, existingUser.id);
    assert.match(pending.verificationCodeHash ?? "", /^[a-f0-9]{64}$/);

    const immediateResend = await api(
      "/api/auth/mobile/google/resend-link-code",
      jsonOptions("POST", {
        continuationToken: start.continuationToken,
      }),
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

    const knownCode = "374921";

    await prisma.pendingSocialAuthentication.update({
      where: {
        id: pending.id,
      },
      data: {
        verificationCodeHash: hashSocialAuthLinkCode(
          AuthProvider.GOOGLE,
          fixture.identity.subject,
          fixture.identity.email,
          knownCode,
        ),
        attempts: 0,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const confirmation = await api(
      "/api/auth/mobile/google/verify-link",
      jsonOptions("POST", {
        continuationToken: start.continuationToken,
        code: knownCode,
      }),
    );

    assert.equal(
      confirmation.httpStatus,
      200,
      JSON.stringify(confirmation.body),
    );
    assert.equal(confirmation.body.nextStep, "AUTHENTICATED");
    assert.match(confirmation.body.accessToken, /^.+$/);
    assert.match(confirmation.body.refreshToken, /^[A-Fa-f0-9]{128}$/);
    assert.match(confirmation.headers.get("cache-control") ?? "", /no-store/i);

    const linkedIdentity = await prisma.userAuthIdentity.findUniqueOrThrow({
      where: {
        provider_providerSubject: {
          provider: AuthProvider.GOOGLE,
          providerSubject: fixture.identity.subject,
        },
      },
    });

    assert.equal(linkedIdentity.userId, existingUser.id);

    const verifiedUser = await prisma.user.findUniqueOrThrow({
      where: {
        id: existingUser.id,
      },
      select: {
        emailVerifiedAt: true,
        password: true,
      },
    });

    assert.ok(verifiedUser.emailVerifiedAt);
    assert.notEqual(verifiedUser.password, null);

    const consumedPending = await prisma.pendingSocialAuthentication.findUnique(
      {
        where: {
          id: pending.id,
        },
      },
    );

    assert.equal(consumedPending, null);

    const repeatedLogin = await startForFixture(fixture);

    if (repeatedLogin.nextStep !== "AUTHENTICATED") {
      assert.fail(`Etapa inesperada: ${repeatedLogin.nextStep}`);
    }

    assert.match(repeatedLogin.refreshToken, /^[A-Fa-f0-9]{128}$/);

    const passwordLogin = await api(
      "/api/auth/mobile/login",
      jsonOptions("POST", {
        email: fixture.identity.email,
        password: fixturePassword,
      }),
    );

    assert.equal(
      passwordLogin.httpStatus,
      200,
      JSON.stringify(passwordLogin.body),
    );
  });

  it("bloqueia o código após cinco tentativas e permite reenviar", async () => {
    const fixture = createFixture("attempts");

    await createExistingCitizen(fixture);

    const start = await startForFixture(fixture);

    if (start.nextStep !== "VERIFY_ACCOUNT_LINK") {
      assert.fail(`Etapa inesperada: ${start.nextStep}`);
    }

    const continuationTokenHash = hashSocialAuthContinuationToken(
      start.continuationToken,
    );

    const pending = await prisma.pendingSocialAuthentication.findUniqueOrThrow({
      where: {
        continuationTokenHash,
      },
    });

    const correctCode = "593174";

    const knownCodeHash = hashSocialAuthLinkCode(
      AuthProvider.GOOGLE,
      fixture.identity.subject,
      fixture.identity.email,
      correctCode,
    );

    await prisma.pendingSocialAuthentication.update({
      where: {
        id: pending.id,
      },
      data: {
        verificationCodeHash: knownCodeHash,
        attempts: 0,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    for (let attempt = 1; attempt <= SOCIAL_AUTH_MAX_ATTEMPTS; attempt += 1) {
      const result = await api(
        "/api/auth/mobile/google/verify-link",
        jsonOptions("POST", {
          continuationToken: start.continuationToken,
          code: "000000",
        }),
      );

      assert.equal(
        result.httpStatus,
        attempt < SOCIAL_AUTH_MAX_ATTEMPTS ? 400 : 429,
        JSON.stringify(result.body),
      );
      assert.match(result.headers.get("cache-control") ?? "", /no-store/i);
    }

    const blockedCorrectCode = await api(
      "/api/auth/mobile/google/verify-link",
      jsonOptions("POST", {
        continuationToken: start.continuationToken,
        code: correctCode,
      }),
    );

    assert.equal(blockedCorrectCode.httpStatus, 429);

    const blockedPending =
      await prisma.pendingSocialAuthentication.findUniqueOrThrow({
        where: {
          id: pending.id,
        },
      });

    assert.equal(blockedPending.attempts, SOCIAL_AUTH_MAX_ATTEMPTS);

    await prisma.pendingSocialAuthentication.update({
      where: {
        id: pending.id,
      },
      data: {
        resendAvailableAt: new Date(Date.now() - 1000),
      },
    });

    const resend = await api(
      "/api/auth/mobile/google/resend-link-code",
      jsonOptions("POST", {
        continuationToken: start.continuationToken,
      }),
    );

    assert.equal(resend.httpStatus, 200, JSON.stringify(resend.body));
    assert.equal(resend.body.expiresInSeconds, 600);
    assert.equal(resend.body.resendAvailableInSeconds, 60);
    assert.equal("code" in resend.body, false);

    const resetPending =
      await prisma.pendingSocialAuthentication.findUniqueOrThrow({
        where: {
          id: pending.id,
        },
      });

    assert.equal(resetPending.attempts, 0);
    assert.match(resetPending.verificationCodeHash ?? "", /^[a-f0-9]{64}$/);
    assert.notEqual(resetPending.verificationCodeHash, knownCodeHash);
  });

  it("não permite que o Google contorne uma exclusão agendada", async () => {
    const fixture = createFixture("deletion-pending");

    const user = await createExistingCitizen(fixture, {
      accountStatus: UserAccountStatus.DELETION_PENDING,
    });

    await prisma.userAuthIdentity.create({
      data: {
        provider: AuthProvider.GOOGLE,
        providerSubject: fixture.identity.subject,
        providerEmail: fixture.identity.email,
        userId: user.id,
      },
    });

    await assert.rejects(
      () => startForFixture(fixture),
      /Conta com exclusão agendada/,
    );

    const activeRefreshTokens = await prisma.refreshToken.count({
      where: {
        userId: user.id,
        revokedAt: null,
      },
    });

    assert.equal(activeRefreshTokens, 0);
  });

  it("consome o cadastro pendente uma única vez em requisições concorrentes", async () => {
    const fixture = createFixture("concurrent");

    const start = await startForFixture(fixture);

    if (start.nextStep !== "COMPLETE_REGISTRATION") {
      assert.fail(`Etapa inesperada: ${start.nextStep}`);
    }

    const requestBody = {
      continuationToken: start.continuationToken,
      name: fixture.identity.name,
      cpf: fixture.cpf,
      birthDate: "2000-01-15",
    };

    const results = await Promise.all([
      api(
        "/api/auth/mobile/google/complete-registration",
        jsonOptions("POST", requestBody),
      ),
      api(
        "/api/auth/mobile/google/complete-registration",
        jsonOptions("POST", requestBody),
      ),
    ]);

    assert.equal(
      results.filter((result) => result.httpStatus === 201).length,
      1,
    );

    assert.equal(
      results.filter((result) => result.httpStatus >= 400).length,
      1,
    );

    const users = await prisma.user.findMany({
      where: {
        email: fixture.identity.email,
      },
      select: {
        id: true,
      },
    });

    assert.equal(users.length, 1);

    const identityCount = await prisma.userAuthIdentity.count({
      where: {
        provider: AuthProvider.GOOGLE,
        providerSubject: fixture.identity.subject,
      },
    });

    assert.equal(identityCount, 1);

    const activeRefreshTokens = await prisma.refreshToken.count({
      where: {
        userId: users[0].id,
        revokedAt: null,
      },
    });

    assert.equal(activeRefreshTokens, 1);
  });
});
