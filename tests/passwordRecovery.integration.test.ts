import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

import {
  UserAccountStatus,
  UserRole,
} from "@prisma/client";

import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { comparePassword, hashPassword } from "../src/utils/hash";
import { PASSWORD_RECOVERY_MAX_ATTEMPTS, hashPasswordRecoveryCode, hashPasswordRecoveryResetToken } from "../src/utils/passwordRecoverySecurity";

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

let server: Server | undefined;
let baseUrl = "";
let fixtureSequence = 0;

const fixtureEmailPrefix = "password-recovery.";
const fixturePassword = "RecoveryInicial@2026!";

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

function jsonOptions(
  method: "POST",
  body?: unknown,
): RequestInit {
  return {
    method,
    headers: {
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
  role = UserRole.CITIZEN,
  isActive = true,
  accountStatus = UserAccountStatus.ACTIVE,
  emailVerifiedAt = new Date(),
  password = fixturePassword,
}: {
  label: string;
  role?: UserRole;
  isActive?: boolean;
  accountStatus?: UserAccountStatus;
  emailVerifiedAt?: Date | null;
  password?: string | null;
}): Promise<Credentials> {
  const suffix = nextSuffix();
  const normalizedLabel = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".");

  const email =
    `${fixtureEmailPrefix}${normalizedLabel}.${suffix}@test.local`;

  const user = await prisma.user.create({
    data: {
      name: `Password Recovery ${label} ${suffix}`,
      email,
      cpf: `39800000${suffix}`,
      password:
        password === null
          ? null
          : await hashPassword(password),
      birthDate: new Date("2000-01-15T00:00:00.000Z"),
      role,
      isActive,
      accountStatus,
      emailVerifiedAt:
        role === UserRole.CITIZEN
          ? emailVerifiedAt
          : null,
    },
    select: {
      id: true,
      email: true,
    },
  });

  return {
    ...user,
    password: password ?? "",
  };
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

  if (userIds.length === 0) {
    return;
  }

  await prisma.passwordRecovery.deleteMany({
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

describe(
  "recuperacao de senha",
  { concurrency: false },
  () => {
    it("nao revela existencia da conta e armazena somente hash do codigo", async () => {
      const user = await createUser({
        label: "generic-response",
      });

      const existingAccount = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      const nonexistentAccount = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email:
            `${fixtureEmailPrefix}inexistente.${nextSuffix()}@test.local`,
        }),
      );

      assert.equal(
        existingAccount.httpStatus,
        200,
        JSON.stringify(existingAccount.body),
      );
      assert.equal(
        nonexistentAccount.httpStatus,
        200,
        JSON.stringify(nonexistentAccount.body),
      );

      assert.deepEqual(
        existingAccount.body,
        nonexistentAccount.body,
      );

      assert.match(
        existingAccount.headers.get("cache-control") ?? "",
        /no-store/i,
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.match(recovery.codeHash, /^[a-f0-9]{64}$/);
      assert.doesNotMatch(recovery.codeHash, /^\d{6}$/);
      assert.equal(recovery.attempts, 0);
      assert.equal(recovery.resetTokenHash, null);
      assert.equal(recovery.verifiedAt, null);
      assert.equal(recovery.usedAt, null);
    });
  },
);

describe(
  "recuperacao de senha - validacao do codigo",
  { concurrency: false },
  () => {
    it("incrementa tentativas quando o codigo esta incorreto", async () => {
      const user = await createUser({
        label: "wrong-code",
      });

      const requestResult = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        requestResult.httpStatus,
        200,
        JSON.stringify(requestResult.body),
      );

      const correctCode = "123456";

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          codeHash: hashPasswordRecoveryCode(
            user.id,
            correctCode,
          ),
          attempts: 0,
          codeExpiresAt: new Date(
            Date.now() + 10 * 60 * 1000,
          ),
        },
      });

      const wrongCodeResult = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: "000000",
        }),
      );

      assert.equal(
        wrongCodeResult.httpStatus,
        400,
        JSON.stringify(wrongCodeResult.body),
      );
      assert.equal(
        wrongCodeResult.body.message,
        "Código de recuperação inválido ou expirado",
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
          select: {
            attempts: true,
          },
        });

      assert.equal(recovery.attempts, 1);
    });
  },
);

describe(
  "recuperacao de senha - expiracao do codigo",
  { concurrency: false },
  () => {
    it("recusa codigo expirado sem consumir nova tentativa", async () => {
      const user = await createUser({
        label: "expired-code",
      });

      const requestResult = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        requestResult.httpStatus,
        200,
        JSON.stringify(requestResult.body),
      );

      const expiredCode = "234567";

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          codeHash: hashPasswordRecoveryCode(
            user.id,
            expiredCode,
          ),
          attempts: 0,
          codeExpiresAt: new Date(Date.now() - 1000),
        },
      });

      const result = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: expiredCode,
        }),
      );

      assert.equal(
        result.httpStatus,
        400,
        JSON.stringify(result.body),
      );
      assert.equal(
        result.body.message,
        "Código de recuperação inválido ou expirado",
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
          select: {
            attempts: true,
          },
        });

      assert.equal(recovery.attempts, 0);
    });
  },
);

describe(
  "recuperacao de senha - limite de tentativas",
  { concurrency: false },
  () => {
    it("bloqueia a validacao depois do limite de tentativas", async () => {
      const user = await createUser({
        label: "max-attempts",
      });

      const requestResult = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        requestResult.httpStatus,
        200,
        JSON.stringify(requestResult.body),
      );

      const correctCode = "345678";

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          codeHash: hashPasswordRecoveryCode(
            user.id,
            correctCode,
          ),
          attempts: 0,
          codeExpiresAt: new Date(
            Date.now() + 10 * 60 * 1000,
          ),
        },
      });

      for (
        let attempt = 1;
        attempt <= PASSWORD_RECOVERY_MAX_ATTEMPTS;
        attempt += 1
      ) {
        const result = await api(
          "/api/auth/password-recovery/verify",
          jsonOptions("POST", {
            email: user.email,
            code: "000000",
          }),
        );

        assert.equal(
          result.httpStatus,
          400,
          JSON.stringify(result.body),
        );
      }

      const blockedCorrectCode = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: correctCode,
        }),
      );

      assert.equal(
        blockedCorrectCode.httpStatus,
        400,
        JSON.stringify(blockedCorrectCode.body),
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
          select: {
            attempts: true,
            verifiedAt: true,
            resetTokenHash: true,
          },
        });

      assert.equal(
        recovery.attempts,
        PASSWORD_RECOVERY_MAX_ATTEMPTS,
      );
      assert.equal(recovery.verifiedAt, null);
      assert.equal(recovery.resetTokenHash, null);
    });
  },
);

describe(
  "recuperacao de senha - codigo valido",
  { concurrency: false },
  () => {
    it("gera token opaco, armazena somente hash e impede reutilizar o codigo", async () => {
      const user = await createUser({
        label: "valid-code",
      });

      const requestResult = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        requestResult.httpStatus,
        200,
        JSON.stringify(requestResult.body),
      );

      const correctCode = "456789";

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          codeHash: hashPasswordRecoveryCode(
            user.id,
            correctCode,
          ),
          attempts: 0,
          codeExpiresAt: new Date(
            Date.now() + 10 * 60 * 1000,
          ),
        },
      });

      const verification = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: correctCode,
        }),
      );

      assert.equal(
        verification.httpStatus,
        200,
        JSON.stringify(verification.body),
      );
      assert.match(
        verification.body.resetToken,
        /^[a-f0-9]{64}$/,
      );
      assert.equal(
        verification.body.expiresInSeconds,
        900,
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.ok(recovery.verifiedAt);
      assert.ok(recovery.resetTokenHash);
      assert.equal(
        recovery.resetTokenHash,
        hashPasswordRecoveryResetToken(
          verification.body.resetToken,
        ),
      );
      assert.notEqual(
        recovery.resetTokenHash,
        verification.body.resetToken,
      );

      const reusedCode = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: correctCode,
        }),
      );

      assert.equal(
        reusedCode.httpStatus,
        400,
        JSON.stringify(reusedCode.body),
      );
    });
  },
);

describe(
  "recuperacao de senha - redefinicao",
  { concurrency: false },
  () => {
    it("troca a senha, incrementa a sessao e revoga refresh tokens anteriores", async () => {
      const user = await createUser({
        label: "successful-reset",
      });

      const requestResult = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        requestResult.httpStatus,
        200,
        JSON.stringify(requestResult.body),
      );

      const correctCode = "567890";

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          codeHash: hashPasswordRecoveryCode(
            user.id,
            correctCode,
          ),
          attempts: 0,
          codeExpiresAt: new Date(
            Date.now() + 10 * 60 * 1000,
          ),
        },
      });

      const verification = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: correctCode,
        }),
      );

      assert.equal(
        verification.httpStatus,
        200,
        JSON.stringify(verification.body),
      );

      const oldSession = await api(
        "/api/auth/mobile/login",
        jsonOptions("POST", {
          email: user.email,
          password: user.password,
        }),
      );

      assert.equal(
        oldSession.httpStatus,
        200,
        JSON.stringify(oldSession.body),
      );
      assert.equal(
        typeof oldSession.body.refreshToken,
        "string",
      );

      const newPassword = "RecoveryNovaSegura@2026!";

      const reset = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken: verification.body.resetToken,
          newPassword,
          confirmPassword: newPassword,
        }),
      );

      assert.equal(
        reset.httpStatus,
        200,
        JSON.stringify(reset.body),
      );
      assert.equal(
        reset.body.message,
        "Senha redefinida com sucesso. Faça login novamente.",
      );
      assert.equal("token" in reset.body, false);
      assert.equal("accessToken" in reset.body, false);
      assert.equal("refreshToken" in reset.body, false);

      const persistedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: user.id,
          },
          select: {
            password: true,
            sessionVersion: true,
          },
        });

      assert.ok(persistedUser.password);
      assert.equal(persistedUser.sessionVersion, 1);
      assert.equal(
        await comparePassword(
          newPassword,
          persistedUser.password,
        ),
        true,
      );
      assert.equal(
        await comparePassword(
          user.password,
          persistedUser.password,
        ),
        false,
      );

      assert.equal(
        await prisma.refreshToken.count({
          where: {
            userId: user.id,
            revokedAt: null,
          },
        }),
        0,
      );

      const oldRefresh = await api(
        "/api/auth/mobile/refresh",
        jsonOptions("POST", {
          refreshToken: oldSession.body.refreshToken,
        }),
      );

      assert.equal(
        oldRefresh.httpStatus,
        401,
        JSON.stringify(oldRefresh.body),
      );

      const oldPasswordLogin = await api(
        "/api/auth/mobile/login",
        jsonOptions("POST", {
          email: user.email,
          password: user.password,
        }),
      );

      assert.equal(oldPasswordLogin.httpStatus, 401);

      const newPasswordLogin = await api(
        "/api/auth/mobile/login",
        jsonOptions("POST", {
          email: user.email,
          password: newPassword,
        }),
      );

      assert.equal(
        newPasswordLogin.httpStatus,
        200,
        JSON.stringify(newPasswordLogin.body),
      );

      const consumedToken = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken: verification.body.resetToken,
          newPassword: "RecoveryOutraSegura@2026!",
          confirmPassword: "RecoveryOutraSegura@2026!",
        }),
      );

      assert.equal(
        consumedToken.httpStatus,
        400,
        JSON.stringify(consumedToken.body),
      );
    });
  },
);

describe(
  "recuperacao de senha - contas inelegiveis",
  { concurrency: false },
  () => {
    it("nao revela estado de contas inelegiveis e nao cria recuperacao", async () => {
      const inactiveUser = await createUser({
        label: "inactive",
        isActive: false,
      });

      const deletionPendingUser = await createUser({
        label: "deletion-pending",
        accountStatus: UserAccountStatus.DELETION_PENDING,
      });

      const passwordlessUser = await createUser({
        label: "passwordless",
        password: null,
      });

      const unverifiedCitizen = await createUser({
        label: "unverified",
        emailVerifiedAt: null,
      });

      const users = [
        inactiveUser,
        deletionPendingUser,
        passwordlessUser,
        unverifiedCitizen,
      ];

      let expectedBody: unknown;

      for (const user of users) {
        const result = await api(
          "/api/auth/password-recovery/request",
          jsonOptions("POST", {
            email: user.email,
          }),
        );

        assert.equal(
          result.httpStatus,
          200,
          JSON.stringify(result.body),
        );

        if (expectedBody === undefined) {
          expectedBody = result.body;
        } else {
          assert.deepEqual(result.body, expectedBody);
        }

        assert.equal(
          await prisma.passwordRecovery.count({
            where: {
              userId: user.id,
            },
          }),
          0,
        );
      }
    });
  },
);

describe(
  "recuperacao de senha - novo envio",
  { concurrency: false },
  () => {
    it("invalida token anterior quando um novo codigo e solicitado", async () => {
      const user = await createUser({
        label: "request-again",
      });

      const firstRequest = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        firstRequest.httpStatus,
        200,
        JSON.stringify(firstRequest.body),
      );

      const firstCode = "678901";

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          codeHash: hashPasswordRecoveryCode(
            user.id,
            firstCode,
          ),
          attempts: 0,
          codeExpiresAt: new Date(
            Date.now() + 10 * 60 * 1000,
          ),
        },
      });

      const verification = await api(
        "/api/auth/password-recovery/verify",
        jsonOptions("POST", {
          email: user.email,
          code: firstCode,
        }),
      );

      assert.equal(
        verification.httpStatus,
        200,
        JSON.stringify(verification.body),
      );

      const oldResetToken = verification.body.resetToken;

      await prisma.passwordRecovery.update({
        where: {
          userId: user.id,
        },
        data: {
          resendAvailableAt: new Date(Date.now() - 1000),
        },
      });

      const secondRequest = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        secondRequest.httpStatus,
        200,
        JSON.stringify(secondRequest.body),
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.equal(recovery.attempts, 0);
      assert.equal(recovery.verifiedAt, null);
      assert.equal(recovery.resetTokenHash, null);
      assert.equal(recovery.resetTokenExpiresAt, null);
      assert.equal(recovery.usedAt, null);

      const oldTokenAttempt = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken: oldResetToken,
          newPassword: "RecoveryNovoEnvio@2026!",
          confirmPassword: "RecoveryNovoEnvio@2026!",
        }),
      );

      assert.equal(
        oldTokenAttempt.httpStatus,
        400,
        JSON.stringify(oldTokenAttempt.body),
      );
      assert.equal(
        oldTokenAttempt.body.message,
        "Token de recuperação inválido ou expirado",
      );
    });
  },
);

describe(
  "recuperacao de senha - cooldown",
  { concurrency: false },
  () => {
    it("nao rotaciona o codigo durante o cooldown de reenvio", async () => {
      const user = await createUser({
        label: "cooldown",
      });

      const firstRequest = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        firstRequest.httpStatus,
        200,
        JSON.stringify(firstRequest.body),
      );

      const firstRecovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      const secondRequest = await api(
        "/api/auth/password-recovery/request",
        jsonOptions("POST", {
          email: user.email,
        }),
      );

      assert.equal(
        secondRequest.httpStatus,
        200,
        JSON.stringify(secondRequest.body),
      );
      assert.deepEqual(
        secondRequest.body,
        firstRequest.body,
      );

      const secondRecovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.equal(
        secondRecovery.codeHash,
        firstRecovery.codeHash,
      );
      assert.equal(
        secondRecovery.resendAvailableAt.getTime(),
        firstRecovery.resendAvailableAt.getTime(),
      );
      assert.equal(
        secondRecovery.codeExpiresAt.getTime(),
        firstRecovery.codeExpiresAt.getTime(),
      );
    });
  },
);

describe(
  "recuperacao de senha - expiracao do token",
  { concurrency: false },
  () => {
    it("recusa reset token expirado sem alterar a senha", async () => {
      const user = await createUser({
        label: "expired-reset-token",
      });

      const resetToken =
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

      await prisma.passwordRecovery.create({
        data: {
          userId: user.id,
          codeHash: hashPasswordRecoveryCode(
            user.id,
            "789012",
          ),
          attempts: 1,
          codeExpiresAt: new Date(Date.now() - 1000),
          resendAvailableAt: new Date(Date.now() - 1000),
          verifiedAt: new Date(Date.now() - 20 * 60 * 1000),
          resetTokenHash:
            hashPasswordRecoveryResetToken(resetToken),
          resetTokenExpiresAt: new Date(Date.now() - 1000),
        },
      });

      const result = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken,
          newPassword: "RecoveryExpiradaNova@2026!",
          confirmPassword: "RecoveryExpiradaNova@2026!",
        }),
      );

      assert.equal(
        result.httpStatus,
        400,
        JSON.stringify(result.body),
      );
      assert.equal(
        result.body.message,
        "Token de recuperação inválido ou expirado",
      );

      const persistedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: user.id,
          },
          select: {
            password: true,
            sessionVersion: true,
          },
        });

      assert.ok(persistedUser.password);
      assert.equal(persistedUser.sessionVersion, 0);
      assert.equal(
        await comparePassword(
          user.password,
          persistedUser.password,
        ),
        true,
      );
    });
  },
);

describe(
  "recuperacao de senha - mesma senha",
  { concurrency: false },
  () => {
    it("recusa a senha atual sem consumir o reset token", async () => {
      const user = await createUser({
        label: "same-password",
      });

      const resetToken =
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

      await prisma.passwordRecovery.create({
        data: {
          userId: user.id,
          codeHash: hashPasswordRecoveryCode(
            user.id,
            "890123",
          ),
          attempts: 1,
          codeExpiresAt: new Date(Date.now() - 1000),
          resendAvailableAt: new Date(Date.now() - 1000),
          verifiedAt: new Date(),
          resetTokenHash:
            hashPasswordRecoveryResetToken(resetToken),
          resetTokenExpiresAt: new Date(
            Date.now() + 15 * 60 * 1000,
          ),
        },
      });

      const result = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken,
          newPassword: user.password,
          confirmPassword: user.password,
        }),
      );

      assert.equal(
        result.httpStatus,
        400,
        JSON.stringify(result.body),
      );
      assert.equal(
        result.body.message,
        "A nova senha deve ser diferente da senha atual",
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.equal(recovery.usedAt, null);
      assert.equal(
        recovery.resetTokenHash,
        hashPasswordRecoveryResetToken(resetToken),
      );
      assert.ok(recovery.resetTokenExpiresAt);

      const persistedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: user.id,
          },
          select: {
            password: true,
            sessionVersion: true,
          },
        });

      assert.ok(persistedUser.password);
      assert.equal(persistedUser.sessionVersion, 0);
      assert.equal(
        await comparePassword(
          user.password,
          persistedUser.password,
        ),
        true,
      );
    });
  },
);

describe(
  "recuperacao de senha - validacao da nova senha",
  { concurrency: false },
  () => {
    it("recusa senha fraca e confirmacao diferente sem consumir o token", async () => {
      const user = await createUser({
        label: "password-validation",
      });

      const resetToken =
        "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

      await prisma.passwordRecovery.create({
        data: {
          userId: user.id,
          codeHash: hashPasswordRecoveryCode(
            user.id,
            "901234",
          ),
          attempts: 1,
          codeExpiresAt: new Date(Date.now() - 1000),
          resendAvailableAt: new Date(Date.now() - 1000),
          verifiedAt: new Date(),
          resetTokenHash:
            hashPasswordRecoveryResetToken(resetToken),
          resetTokenExpiresAt: new Date(
            Date.now() + 15 * 60 * 1000,
          ),
        },
      });

      const weakPassword = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken,
          newPassword: "Senha@123",
          confirmPassword: "Senha@123",
        }),
      );

      assert.equal(
        weakPassword.httpStatus,
        400,
        JSON.stringify(weakPassword.body),
      );

      const mismatchedConfirmation = await api(
        "/api/auth/password-recovery/reset",
        jsonOptions("POST", {
          resetToken,
          newPassword: "RecoveryValidacao@2026!",
          confirmPassword: "RecoveryDiferente@2026!",
        }),
      );

      assert.equal(
        mismatchedConfirmation.httpStatus,
        400,
        JSON.stringify(mismatchedConfirmation.body),
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.equal(recovery.usedAt, null);
      assert.equal(
        recovery.resetTokenHash,
        hashPasswordRecoveryResetToken(resetToken),
      );

      const persistedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: user.id,
          },
          select: {
            password: true,
            sessionVersion: true,
          },
        });

      assert.ok(persistedUser.password);
      assert.equal(persistedUser.sessionVersion, 0);
      assert.equal(
        await comparePassword(
          user.password,
          persistedUser.password,
        ),
        true,
      );
    });
  },
);

describe(
  "recuperacao de senha - concorrencia do reset token",
  { concurrency: false },
  () => {
    it("consome o reset token atomicamente em requisicoes concorrentes", async () => {
      const user = await createUser({
        label: "concurrent-reset-token",
      });

      const resetToken =
        "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";

      await prisma.passwordRecovery.create({
        data: {
          userId: user.id,
          codeHash: hashPasswordRecoveryCode(
            user.id,
            "012345",
          ),
          attempts: 1,
          codeExpiresAt: new Date(Date.now() - 1000),
          resendAvailableAt: new Date(Date.now() - 1000),
          verifiedAt: new Date(),
          resetTokenHash:
            hashPasswordRecoveryResetToken(resetToken),
          resetTokenExpiresAt: new Date(
            Date.now() + 15 * 60 * 1000,
          ),
        },
      });

      const newPassword = "RecoveryConcorrente@2026!";

      const [firstReset, secondReset] = await Promise.all([
        api(
          "/api/auth/password-recovery/reset",
          jsonOptions("POST", {
            resetToken,
            newPassword,
            confirmPassword: newPassword,
          }),
        ),
        api(
          "/api/auth/password-recovery/reset",
          jsonOptions("POST", {
            resetToken,
            newPassword,
            confirmPassword: newPassword,
          }),
        ),
      ]);

      const statuses = [
        firstReset.httpStatus,
        secondReset.httpStatus,
      ].sort((a, b) => a - b);

      assert.deepEqual(statuses, [200, 400]);

      const persistedUser =
        await prisma.user.findUniqueOrThrow({
          where: {
            id: user.id,
          },
          select: {
            password: true,
            sessionVersion: true,
          },
        });

      assert.ok(persistedUser.password);
      assert.equal(persistedUser.sessionVersion, 1);
      assert.equal(
        await comparePassword(
          newPassword,
          persistedUser.password,
        ),
        true,
      );

      const recovery =
        await prisma.passwordRecovery.findUniqueOrThrow({
          where: {
            userId: user.id,
          },
        });

      assert.ok(recovery.usedAt);
      assert.equal(recovery.resetTokenHash, null);
      assert.equal(recovery.resetTokenExpiresAt, null);
    });
  },
);
