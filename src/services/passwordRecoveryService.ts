import { AppError } from "../errors/AppError";
import { Prisma, UserAccountStatus, UserRole } from "@prisma/client";

import { comparePassword, hashPassword } from "../utils/hash";

import { prisma } from "../lib/prisma";
import { normalizeUserEmail } from "../utils/userIdentity";
import {
  PASSWORD_RECOVERY_CODE_TTL_MS,
  PASSWORD_RECOVERY_MAX_ATTEMPTS,
  PASSWORD_RECOVERY_RESEND_COOLDOWN_MS,
  PASSWORD_RECOVERY_RESET_TOKEN_TTL_MS,
  generatePasswordRecoveryCode,
  generatePasswordRecoveryResetToken,
  hashPasswordRecoveryCode,
  hashPasswordRecoveryResetToken,
  matchesPasswordRecoveryCode,
} from "../utils/passwordRecoverySecurity";
import {
  sendPasswordChangedNotification,
  sendPasswordRecoveryCode,
} from "./mailService";

interface ResetPasswordWithRecoveryData {
  resetToken: string;
  newPassword: string;
}

const PASSWORD_RECOVERY_GENERIC_MESSAGE =
  "Se existir uma conta elegível para este e-mail, enviaremos um código de recuperação.";

const PASSWORD_RECOVERY_REQUEST_MIN_RESPONSE_MS = 500;

async function waitForMinimumResponseTime(startedAt: number) {
  const elapsed = Date.now() - startedAt;
  const remaining = PASSWORD_RECOVERY_REQUEST_MIN_RESPONSE_MS - elapsed;

  if (remaining > 0) {
    await new Promise((resolve) => setTimeout(resolve, remaining));
  }
}

function genericPasswordRecoveryResponse() {
  return {
    message: PASSWORD_RECOVERY_GENERIC_MESSAGE,
  };
}

async function requestPasswordRecovery(email: string) {
  const startedAt = Date.now();
  const normalizedEmail = normalizeUserEmail(email);
  const now = new Date();

  const response = genericPasswordRecoveryResponse();

  const user = await prisma.user.findUnique({
    where: {
      email: normalizedEmail,
    },
    select: {
      id: true,
      email: true,
      password: true,
      role: true,
      isActive: true,
      accountStatus: true,
      emailVerifiedAt: true,
    },
  });

  if (
    !user ||
    !user.isActive ||
    user.accountStatus !== UserAccountStatus.ACTIVE ||
    !user.password ||
    (user.role === UserRole.CITIZEN && !user.emailVerifiedAt)
  ) {
    const dummyCode = generatePasswordRecoveryCode();

    hashPasswordRecoveryCode("00000000-0000-0000-0000-000000000000", dummyCode);

    await waitForMinimumResponseTime(startedAt);

    return response;
  }

  const existingRecovery = await prisma.passwordRecovery.findUnique({
    where: {
      userId: user.id,
    },
  });

  if (existingRecovery && existingRecovery.resendAvailableAt > now) {
    await waitForMinimumResponseTime(startedAt);

    return response;
  }

  const code = generatePasswordRecoveryCode();

  const codeHash = hashPasswordRecoveryCode(user.id, code);

  const codeExpiresAt = new Date(now.getTime() + PASSWORD_RECOVERY_CODE_TTL_MS);

  const resendAvailableAt = new Date(
    now.getTime() + PASSWORD_RECOVERY_RESEND_COOLDOWN_MS,
  );

  let recoveryStored = false;

  if (existingRecovery) {
    const updateResult = await prisma.passwordRecovery.updateMany({
      where: {
        id: existingRecovery.id,
        resendAvailableAt: {
          lte: now,
        },
      },
      data: {
        codeHash,
        attempts: 0,
        codeExpiresAt,
        resendAvailableAt,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
        verifiedAt: null,
        usedAt: null,
      },
    });

    recoveryStored = updateResult.count === 1;
  } else {
    try {
      await prisma.passwordRecovery.create({
        data: {
          userId: user.id,
          codeHash,
          attempts: 0,
          codeExpiresAt,
          resendAvailableAt,
        },
      });

      recoveryStored = true;
    } catch (error) {
      const concurrentRequest =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002";

      if (!concurrentRequest) {
        throw error;
      }
    }
  }

  if (!recoveryStored) {
    await waitForMinimumResponseTime(startedAt);

    return response;
  }

  try {
    await sendPasswordRecoveryCode(normalizedEmail, code);
  } catch {
    await prisma.passwordRecovery.updateMany({
      where: {
        userId: user.id,
        codeHash,
      },
      data: {
        codeExpiresAt: new Date(),
        resendAvailableAt: new Date(),
      },
    });
  }

  await waitForMinimumResponseTime(startedAt);

  return response;
}

async function verifyPasswordRecoveryCode(email: string, code: string) {
  const normalizedEmail = normalizeUserEmail(email);
  const now = new Date();

  const user = await prisma.user.findUnique({
    where: {
      email: normalizedEmail,
    },
    select: {
      id: true,
      password: true,
      role: true,
      isActive: true,
      accountStatus: true,
      emailVerifiedAt: true,
    },
  });

  if (
    !user ||
    !user.isActive ||
    user.accountStatus !== UserAccountStatus.ACTIVE ||
    !user.password ||
    (user.role === UserRole.CITIZEN && !user.emailVerifiedAt)
  ) {
    throw new AppError(400, "Código de recuperação inválido ou expirado");
  }

  const recovery = await prisma.passwordRecovery.findUnique({
    where: {
      userId: user.id,
    },
  });

  if (
    !recovery ||
    recovery.codeExpiresAt <= now ||
    recovery.attempts >= PASSWORD_RECOVERY_MAX_ATTEMPTS ||
    recovery.verifiedAt ||
    recovery.usedAt ||
    recovery.resetTokenHash
  ) {
    throw new AppError(400, "Código de recuperação inválido ou expirado");
  }

  const attemptClaim = await prisma.passwordRecovery.updateMany({
    where: {
      id: recovery.id,
      codeHash: recovery.codeHash,
      codeExpiresAt: {
        gt: now,
      },
      attempts: {
        lt: PASSWORD_RECOVERY_MAX_ATTEMPTS,
      },
      verifiedAt: null,
      usedAt: null,
      resetTokenHash: null,
    },
    data: {
      attempts: {
        increment: 1,
      },
    },
  });

  if (attemptClaim.count !== 1) {
    throw new AppError(400, "Código de recuperação inválido ou expirado");
  }

  const codeMatches = matchesPasswordRecoveryCode(
    user.id,
    code,
    recovery.codeHash,
  );

  if (!codeMatches) {
    throw new AppError(400, "Código de recuperação inválido ou expirado");
  }

  const resetToken = generatePasswordRecoveryResetToken();

  const resetTokenHash = hashPasswordRecoveryResetToken(resetToken);

  const resetTokenExpiresAt = new Date(
    now.getTime() + PASSWORD_RECOVERY_RESET_TOKEN_TTL_MS,
  );

  const verificationClaim = await prisma.passwordRecovery.updateMany({
    where: {
      id: recovery.id,
      codeHash: recovery.codeHash,
      codeExpiresAt: {
        gt: new Date(),
      },
      attempts: {
        lte: PASSWORD_RECOVERY_MAX_ATTEMPTS,
      },
      verifiedAt: null,
      usedAt: null,
      resetTokenHash: null,
    },
    data: {
      verifiedAt: new Date(),
      codeExpiresAt: new Date(),
      resetTokenHash,
      resetTokenExpiresAt,
    },
  });

  if (verificationClaim.count !== 1) {
    throw new AppError(400, "Código de recuperação inválido ou expirado");
  }

  return {
    resetToken,
    expiresInSeconds: PASSWORD_RECOVERY_RESET_TOKEN_TTL_MS / 1000,
  };
}

async function resetPasswordWithRecovery({
  resetToken,
  newPassword,
}: ResetPasswordWithRecoveryData) {
  const now = new Date();

  const resetTokenHash = hashPasswordRecoveryResetToken(resetToken);

  const recovery = await prisma.passwordRecovery.findUnique({
    where: {
      resetTokenHash,
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          password: true,
          role: true,
          isActive: true,
          accountStatus: true,
          emailVerifiedAt: true,
        },
      },
    },
  });

  if (
    !recovery ||
    !recovery.verifiedAt ||
    recovery.usedAt ||
    !recovery.resetTokenExpiresAt ||
    recovery.resetTokenExpiresAt <= now ||
    !recovery.user.isActive ||
    recovery.user.accountStatus !== UserAccountStatus.ACTIVE ||
    !recovery.user.password ||
    (recovery.user.role === UserRole.CITIZEN && !recovery.user.emailVerifiedAt)
  ) {
    throw new AppError(400, "Token de recuperação inválido ou expirado");
  }

  const newPasswordIsCurrent = await comparePassword(
    newPassword,
    recovery.user.password,
  );

  if (newPasswordIsCurrent) {
    throw new AppError(400, "A nova senha deve ser diferente da senha atual");
  }

  const passwordHash = await hashPassword(newPassword);

  const usedAt = new Date();

  await prisma.$transaction(async (transaction) => {
    const tokenClaim = await transaction.passwordRecovery.updateMany({
      where: {
        id: recovery.id,
        userId: recovery.user.id,
        resetTokenHash,
        resetTokenExpiresAt: {
          gt: new Date(),
        },
        usedAt: null,
      },
      data: {
        usedAt,
        resetTokenHash: null,
        resetTokenExpiresAt: null,
      },
    });

    if (tokenClaim.count !== 1) {
      throw new AppError(400, "Token de recuperação inválido ou expirado");
    }

    const userUpdate = await transaction.user.updateMany({
      where: {
        id: recovery.user.id,
        isActive: true,
        accountStatus: UserAccountStatus.ACTIVE,
        password: recovery.user.password,
        OR: [
          {
            role: {
              not: UserRole.CITIZEN,
            },
          },
          {
            emailVerifiedAt: {
              not: null,
            },
          },
        ],
      },
      data: {
        password: passwordHash,
        temporaryPasswordExpiresAt: null,
        sessionVersion: {
          increment: 1,
        },
      },
    });

    if (userUpdate.count !== 1) {
      throw new AppError(400, "Token de recuperação inválido ou expirado");
    }

    await transaction.refreshToken.updateMany({
      where: {
        userId: recovery.user.id,
        revokedAt: null,
      },
      data: {
        revokedAt: usedAt,
      },
    });
  });

  try {
    await sendPasswordChangedNotification(recovery.user.email);
  } catch {
    console.error(
      "[PasswordRecovery] Senha redefinida, mas a notificação por e-mail não foi enviada",
    );
  }

  return {
    message: "Senha redefinida com sucesso. Faça login novamente.",
  };
}

export {
  PASSWORD_RECOVERY_GENERIC_MESSAGE,
  requestPasswordRecovery,
  verifyPasswordRecoveryCode,
  resetPasswordWithRecovery,
};
