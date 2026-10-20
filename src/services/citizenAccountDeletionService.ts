import {
  CitizenAccountDeletionStatus,
  Prisma,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";

import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import {
  CITIZEN_ACCOUNT_DELETION_CODE_TTL_MS,
  CITIZEN_ACCOUNT_DELETION_GRACE_PERIOD_MS,
  CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS,
  CITIZEN_ACCOUNT_DELETION_RESEND_COOLDOWN_MS,
  generateCitizenAccountDeletionCode,
  generateCitizenAccountReactivationToken,
  hashCitizenAccountDeletionCode,
  hashCitizenAccountReactivationToken,
  matchesCitizenAccountDeletionCode,
} from "../utils/citizenAccountDeletionSecurity";
import {
  sendCitizenAccountDeletionCode,
  sendCitizenAccountDeletionScheduled,
  sendCitizenAccountReactivated,
} from "./citizenAccountDeletionMailService";

const DELETION_BATCH_SIZE = 100;

function buildCitizenAccountReactivationUrl(
  token: string,
) {
  const reactivationUrl = new URL(
    "/conta/reativar",
    env.WEB_URL,
  );

  reactivationUrl.hash = new URLSearchParams({
    token,
  }).toString();

  return reactivationUrl.toString();
}

function getWaitSeconds(availableAt: Date, now: Date) {
  return Math.max(
    1,
    Math.ceil(
      (availableAt.getTime() - now.getTime()) / 1000,
    ),
  );
}

function isUniqueConstraintError(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

function invalidDeletionCodeError() {
  return new AppError(
    400,
    "Código de confirmação inválido ou expirado",
  );
}

function invalidReactivationTokenError() {
  return new AppError(
    400,
    "Link de reativação inválido ou expirado",
  );
}

async function requestCitizenAccountDeletionCode(
  userId: string,
) {
  const now = new Date();

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    select: {
      id: true,
      email: true,
      role: true,
      isActive: true,
      accountStatus: true,
      emailVerifiedAt: true,
      citizenAccountDeletion: {
        select: {
          id: true,
          status: true,
          resendAvailableAt: true,
        },
      },
    },
  });

  if (!user || !user.isActive) {
    throw new AppError(403, "Conta indisponível");
  }

  if (user.role !== UserRole.CITIZEN) {
    throw new AppError(
      403,
      "A exclusão de conta está disponível somente para cidadãos",
    );
  }

  if (user.accountStatus !== UserAccountStatus.ACTIVE) {
    throw new AppError(
      409,
      "A exclusão desta conta já está agendada",
    );
  }

  if (!user.emailVerifiedAt) {
    throw new AppError(
      403,
      "Confirme seu e-mail antes de solicitar a exclusão da conta",
    );
  }

  const existingDeletion = user.citizenAccountDeletion;

  if (
    existingDeletion &&
    existingDeletion.status !==
      CitizenAccountDeletionStatus.PENDING_CONFIRMATION
  ) {
    throw new AppError(
      409,
      "Já existe uma exclusão em processamento para esta conta",
    );
  }

  if (
    existingDeletion?.resendAvailableAt &&
    existingDeletion.resendAvailableAt > now
  ) {
    throw new AppError(
      429,
      `Aguarde ${getWaitSeconds(
        existingDeletion.resendAvailableAt,
        now,
      )} segundos antes de solicitar outro código`,
    );
  }

  const code = generateCitizenAccountDeletionCode();
  const codeHash = hashCitizenAccountDeletionCode(
    user.id,
    code,
  );
  const codeExpiresAt = new Date(
    now.getTime() +
      CITIZEN_ACCOUNT_DELETION_CODE_TTL_MS,
  );
  const resendAvailableAt = new Date(
    now.getTime() +
      CITIZEN_ACCOUNT_DELETION_RESEND_COOLDOWN_MS,
  );

  let deletionId: string;

  if (existingDeletion) {
    const updateResult =
      await prisma.citizenAccountDeletion.updateMany({
        where: {
          id: existingDeletion.id,
          status:
            CitizenAccountDeletionStatus.PENDING_CONFIRMATION,
          OR: [
            {
              resendAvailableAt: null,
            },
            {
              resendAvailableAt: {
                lte: now,
              },
            },
          ],
        },
        data: {
          codeHash,
          attempts: 0,
          codeExpiresAt,
          resendAvailableAt,
          confirmedAt: null,
          scheduledFor: null,
          reactivationTokenHash: null,
          reactivationExpiresAt: null,
        },
      });

    if (updateResult.count !== 1) {
      throw new AppError(
        429,
        "Aguarde antes de solicitar outro código",
      );
    }

    deletionId = existingDeletion.id;
  } else {
    try {
      const deletion =
        await prisma.citizenAccountDeletion.create({
          data: {
            userId: user.id,
            codeHash,
            codeExpiresAt,
            resendAvailableAt,
          },
          select: {
            id: true,
          },
        });

      deletionId = deletion.id;
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AppError(
          429,
          "Aguarde antes de solicitar outro código",
        );
      }

      throw error;
    }
  }

  try {
    await sendCitizenAccountDeletionCode(
      user.email,
      code,
    );
  } catch {
    await prisma.citizenAccountDeletion.updateMany({
      where: {
        id: deletionId,
        codeHash,
      },
      data: {
        resendAvailableAt: new Date(),
      },
    });

    throw new AppError(
      502,
      "Não foi possível enviar o código de exclusão. Tente novamente.",
    );
  }

  return {
    message:
      "Código de confirmação enviado para o e-mail cadastrado",
    expiresInSeconds:
      CITIZEN_ACCOUNT_DELETION_CODE_TTL_MS / 1000,
    resendAvailableInSeconds:
      CITIZEN_ACCOUNT_DELETION_RESEND_COOLDOWN_MS /
      1000,
  };
}

async function rollbackScheduledDeletion(
  userId: string,
  deletionId: string,
  reactivationTokenHash: string,
) {
  await prisma.$transaction(async (transaction) => {
    const requestClaim =
      await transaction.citizenAccountDeletion.updateMany({
        where: {
          id: deletionId,
          userId,
          status:
            CitizenAccountDeletionStatus.SCHEDULED,
          reactivationTokenHash,
        },
        data: {
          status: CitizenAccountDeletionStatus.CANCELED,
        },
      });

    if (requestClaim.count !== 1) {
      return;
    }

    const userUpdate = await transaction.user.updateMany({
      where: {
        id: userId,
        role: UserRole.CITIZEN,
        accountStatus:
          UserAccountStatus.DELETION_PENDING,
      },
      data: {
        accountStatus: UserAccountStatus.ACTIVE,
        sessionVersion: {
          increment: 1,
        },
      },
    });

    if (userUpdate.count !== 1) {
      throw new Error(
        "Não foi possível restaurar a conta após falha de e-mail",
      );
    }

    await transaction.citizenAccountDeletion.deleteMany({
      where: {
        id: deletionId,
        status: CitizenAccountDeletionStatus.CANCELED,
      },
    });
  });
}

async function confirmCitizenAccountDeletion(
  userId: string,
  code: string,
) {
  const now = new Date();

  const deletion =
    await prisma.citizenAccountDeletion.findUnique({
      where: {
        userId,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            isActive: true,
            accountStatus: true,
          },
        },
      },
    });

  if (!deletion) {
    throw invalidDeletionCodeError();
  }

  if (
    deletion.status !==
      CitizenAccountDeletionStatus.PENDING_CONFIRMATION
  ) {
    throw new AppError(
      409,
      "A solicitação de exclusão já foi atualizada",
    );
  }

  if (!deletion.codeHash || !deletion.codeExpiresAt) {
    throw invalidDeletionCodeError();
  }

  if (
    !deletion.user.isActive ||
    deletion.user.role !== UserRole.CITIZEN ||
    deletion.user.accountStatus !==
      UserAccountStatus.ACTIVE
  ) {
    throw new AppError(403, "Conta indisponível");
  }

  if (deletion.codeExpiresAt <= now) {
    throw new AppError(
      400,
      "Código expirado. Solicite um novo código.",
    );
  }

  if (
    deletion.attempts >=
    CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS
  ) {
    throw new AppError(
      429,
      "Código bloqueado por excesso de tentativas. Solicite um novo código.",
    );
  }

  const attemptClaim =
    await prisma.citizenAccountDeletion.updateMany({
      where: {
        id: deletion.id,
        status:
          CitizenAccountDeletionStatus.PENDING_CONFIRMATION,
        codeHash: deletion.codeHash,
        codeExpiresAt: {
          gt: now,
        },
        attempts: {
          lt: CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS,
        },
      },
      data: {
        attempts: {
          increment: 1,
        },
      },
    });

  if (attemptClaim.count !== 1) {
    throw new AppError(
      409,
      "O código foi atualizado ou expirou. Tente novamente.",
    );
  }

  const codeMatches =
    matchesCitizenAccountDeletionCode(
      userId,
      code,
      deletion.codeHash,
    );

  if (!codeMatches) {
    const attemptsRemaining =
      CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS -
      deletion.attempts -
      1;

    if (attemptsRemaining <= 0) {
      throw new AppError(
        429,
        "Código bloqueado por excesso de tentativas. Solicite um novo código.",
      );
    }

    throw new AppError(
      400,
      `Código inválido. Restam ${attemptsRemaining} tentativa(s).`,
    );
  }

  const reactivationToken =
    generateCitizenAccountReactivationToken();
  const reactivationTokenHash =
    hashCitizenAccountReactivationToken(
      reactivationToken,
    );
  const scheduledFor = new Date(
    now.getTime() +
      CITIZEN_ACCOUNT_DELETION_GRACE_PERIOD_MS,
  );

  await prisma.$transaction(async (transaction) => {
    const deletionClaim =
      await transaction.citizenAccountDeletion.updateMany({
        where: {
          id: deletion.id,
          userId,
          status:
            CitizenAccountDeletionStatus.PENDING_CONFIRMATION,
          codeHash: deletion.codeHash,
          codeExpiresAt: {
            gt: now,
          },
        },
        data: {
          status: CitizenAccountDeletionStatus.SCHEDULED,
          codeHash: null,
          attempts: 0,
          codeExpiresAt: null,
          resendAvailableAt: null,
          confirmedAt: now,
          scheduledFor,
          reactivationTokenHash,
          reactivationExpiresAt: scheduledFor,
        },
      });

    if (deletionClaim.count !== 1) {
      throw new AppError(
        409,
        "A solicitação de exclusão foi atualizada. Tente novamente.",
      );
    }

    const userClaim = await transaction.user.updateMany({
      where: {
        id: userId,
        role: UserRole.CITIZEN,
        isActive: true,
        accountStatus: UserAccountStatus.ACTIVE,
      },
      data: {
        accountStatus:
          UserAccountStatus.DELETION_PENDING,
        sessionVersion: {
          increment: 1,
        },
      },
    });

    if (userClaim.count !== 1) {
      throw new AppError(
        409,
        "Não foi possível bloquear a conta para exclusão",
      );
    }

    await transaction.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
      },
    });
  });

  const reactivationUrl =
    buildCitizenAccountReactivationUrl(
      reactivationToken,
    );

  try {
    await sendCitizenAccountDeletionScheduled(
      deletion.user.email,
      scheduledFor,
      reactivationUrl,
    );
  } catch {
    await rollbackScheduledDeletion(
      userId,
      deletion.id,
      reactivationTokenHash,
    );

    throw new AppError(
      502,
      "Não foi possível enviar o e-mail de recuperação. A exclusão não foi agendada; entre novamente e tente de novo.",
    );
  }

  return {
    message:
      "Conta bloqueada e exclusão definitiva agendada",
    scheduledFor: scheduledFor.toISOString(),
    recoveryPeriodDays:
      CITIZEN_ACCOUNT_DELETION_GRACE_PERIOD_MS /
      (24 * 60 * 60 * 1000),
  };
}

async function reactivateCitizenAccount(token: string) {
  const now = new Date();
  const tokenHash =
    hashCitizenAccountReactivationToken(token);

  const deletion =
    await prisma.citizenAccountDeletion.findUnique({
      where: {
        reactivationTokenHash: tokenHash,
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            accountStatus: true,
          },
        },
      },
    });

  if (
    !deletion ||
    deletion.status !==
      CitizenAccountDeletionStatus.SCHEDULED ||
    !deletion.scheduledFor ||
    !deletion.reactivationExpiresAt ||
    deletion.scheduledFor <= now ||
    deletion.reactivationExpiresAt <= now ||
    deletion.user.role !== UserRole.CITIZEN ||
    deletion.user.accountStatus !==
      UserAccountStatus.DELETION_PENDING
  ) {
    throw invalidReactivationTokenError();
  }

  const email = await prisma.$transaction(
    async (transaction) => {
      const deletionClaim =
        await transaction.citizenAccountDeletion.updateMany({
          where: {
            id: deletion.id,
            status:
              CitizenAccountDeletionStatus.SCHEDULED,
            reactivationTokenHash: tokenHash,
            scheduledFor: {
              gt: now,
            },
            reactivationExpiresAt: {
              gt: now,
            },
          },
          data: {
            status:
              CitizenAccountDeletionStatus.CANCELED,
          },
        });

      if (deletionClaim.count !== 1) {
        throw invalidReactivationTokenError();
      }

      const userUpdate = await transaction.user.updateMany({
        where: {
          id: deletion.user.id,
          role: UserRole.CITIZEN,
          accountStatus:
            UserAccountStatus.DELETION_PENDING,
        },
        data: {
          accountStatus: UserAccountStatus.ACTIVE,
          sessionVersion: {
            increment: 1,
          },
        },
      });

      if (userUpdate.count !== 1) {
        throw invalidReactivationTokenError();
      }

      await transaction.refreshToken.deleteMany({
        where: {
          userId: deletion.user.id,
        },
      });

      const deletionResult =
        await transaction.citizenAccountDeletion.deleteMany({
          where: {
            id: deletion.id,
            status:
              CitizenAccountDeletionStatus.CANCELED,
          },
        });

      if (deletionResult.count !== 1) {
        throw invalidReactivationTokenError();
      }

      return deletion.user.email;
    },
  );

  try {
    await sendCitizenAccountReactivated(email);
  } catch (error) {
    console.error(
      "[AccountDeletion] Conta reativada, mas o e-mail de confirmação falhou",
      error,
    );
  }

  return {
    message:
      "Exclusão cancelada. A conta foi reativada com sucesso.",
  };
}

async function deleteDueCitizenAccounts() {
  const now = new Date();

  const dueDeletions =
    await prisma.citizenAccountDeletion.findMany({
      where: {
        status: CitizenAccountDeletionStatus.SCHEDULED,
        scheduledFor: {
          lte: now,
        },
      },
      select: {
        id: true,
        userId: true,
      },
      orderBy: {
        scheduledFor: "asc",
      },
      take: DELETION_BATCH_SIZE,
    });

  let deletedCount = 0;
  let failedCount = 0;

  for (const deletion of dueDeletions) {
    try {
      const deleted = await prisma.$transaction(
        async (transaction) => {
          const deletionClaim =
            await transaction.citizenAccountDeletion.updateMany({
              where: {
                id: deletion.id,
                userId: deletion.userId,
                status:
                  CitizenAccountDeletionStatus.SCHEDULED,
                scheduledFor: {
                  lte: now,
                },
              },
              data: {
                status:
                  CitizenAccountDeletionStatus.PROCESSING,
              },
            });

          if (deletionClaim.count !== 1) {
            return false;
          }

          // Persist revocation atomically before cascade removes the identity.
          const appleIdentities = await transaction.userAuthIdentity.findMany({
            where: { userId: deletion.userId, provider: "APPLE", providerRefreshTokenEncrypted: { not: null }, user: { role: UserRole.CITIZEN, accountStatus: UserAccountStatus.DELETION_PENDING } },
            select: { providerRefreshTokenEncrypted: true },
          });
          for (const identity of appleIdentities) {
            await transaction.appleTokenRevocationTask.upsert({
              where: { tokenEncrypted: identity.providerRefreshTokenEncrypted! },
              create: { tokenEncrypted: identity.providerRefreshTokenEncrypted! },
              update: {},
            });
          }

          const userDeletion =
            await transaction.user.deleteMany({
              where: {
                id: deletion.userId,
                role: UserRole.CITIZEN,
                accountStatus:
                  UserAccountStatus.DELETION_PENDING,
              },
            });

          if (userDeletion.count !== 1) {
            await transaction.citizenAccountDeletion.deleteMany({
              where: {
                id: deletion.id,
                status:
                  CitizenAccountDeletionStatus.PROCESSING,
              },
            });

            return false;
          }

          return true;
        },
      );

      if (deleted) {
        deletedCount += 1;
      }
    } catch (error) {
      failedCount += 1;

      console.error(
        "[AccountDeletion] Falha ao excluir conta agendada",
        {
          deletionId: deletion.id,
          error,
        },
      );
    }
  }

  return {
    deletedCount,
    failedCount,
  };
}

export {
  buildCitizenAccountReactivationUrl,
  requestCitizenAccountDeletionCode,
  confirmCitizenAccountDeletion,
  reactivateCitizenAccount,
  deleteDueCitizenAccounts,
};
