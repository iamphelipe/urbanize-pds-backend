import {
  Prisma,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "../lib/prisma";
import { comparePassword, hashPassword } from "../utils/hash";
import { AppError } from "../errors/AppError";
import {
  isUserIdentityConflict,
  normalizeUserEmail,
} from "../utils/userIdentity";
import {
  EMAIL_VERIFICATION_CODE_TTL_MS,
  EMAIL_VERIFICATION_MAX_ATTEMPTS,
  EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  generateEmailVerificationCode,
  hashEmailVerificationCode,
  matchesEmailVerificationCode,
} from "../utils/emailVerificationCode";
import { sendCitizenEmailChangeCode, sendStaffCurrentEmailChangeCode } from "./mailService";

export const staffEmailChangeRoles: UserRole[] = [
  UserRole.MANAGER, UserRole.DEPARTMENT_MANAGER, UserRole.EXECUTOR,
];

interface UpdateMyProfileData {
  userId: string;
  name?: string;
  phone?: string | null;
  birthDate?: string | null;
}

interface ChangeMyPasswordData {
  userId: string;
  currentPassword: string;
  newPassword: string;
}

interface RequestMyEmailChangeData {
  userId: string;
  email: string;
  currentPassword?: string;
}

interface ConfirmMyEmailChangeData {
  userId: string;
  code: string;
  currentEmailCode?: string;
}

function canChangeEmail(role: UserRole, staff: boolean) {
  return staff ? staffEmailChangeRoles.includes(role) : role === UserRole.CITIZEN;
}

function getWaitSeconds(availableAt: Date, now: Date) {
  return Math.max(
    1,
    Math.ceil(
      (availableAt.getTime() - now.getTime()) / 1000,
    ),
  );
}

function emailAlreadyInUseError() {
  return new AppError(
    409,
    "E-mail já utilizado por outra conta",
  );
}

function invalidEmailChangeCodeError() {
  return new AppError(
    400,
    "Código de confirmação inválido ou expirado",
  );
}

const profileSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  cpf: true,
  birthDate: true,
  role: true,
  isActive: true,
  municipalityId: true,
  departmentId: true,
  createdAt: true,
  updatedAt: true,
  municipality: {
    select: {
      id: true,
      name: true,
      state: true,
      status: true,
    },
  },
  department: {
    select: {
      id: true,
      name: true,
      isActive: true,
    },
  },
} satisfies Prisma.UserSelect;

export async function getMyProfileService(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: profileSelect,
  });

  if (!user || !user.isActive) {
    throw new Error("Usuário inválido ou inativo");
  }

  return user;
}

export async function updateMyProfileService({
  userId,
  name,
  phone,
  birthDate,
}: UpdateMyProfileData) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      isActive: true,
    },
  });

  if (!user || !user.isActive) {
    throw new Error("Usuário inválido ou inativo");
  }

  return prisma.user.update({
    where: {
      id: userId,
    },
    data: {
      ...(name !== undefined && { name }),
      ...(phone !== undefined && {
        phone: phone || null,
      }),
      ...(birthDate !== undefined && {
        birthDate: birthDate ? new Date(birthDate) : null,
      }),
    },
    select: profileSelect,
  });
}

export async function requestMyEmailChangeService({
  userId,
  email,
  currentPassword,
}: RequestMyEmailChangeData) {
  const now = new Date();
  const staff = currentPassword !== undefined;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      password: true,
      role: true,
      isActive: true,
      accountStatus: true,
      emailVerifiedAt: true,
      pendingEmailChange: {
        select: {
          id: true,
          resendAvailableAt: true,
        },
      },
    },
  });

  if (!user || !user.isActive) {
    throw new AppError(403, "Conta indisponível");
  }

  if (!canChangeEmail(user.role, staff)) {
    throw new AppError(
      403,
      "Alteração de e-mail indisponível para este perfil",
    );
  }

  if (user.accountStatus !== UserAccountStatus.ACTIVE) {
    throw new AppError(
      409,
      "Conta indisponível para alteração de e-mail",
    );
  }

  if (!staff && !user.emailVerifiedAt) {
    throw new AppError(
      403,
      "Confirme seu e-mail atual antes de solicitar a alteração",
    );
  }

  if (staff && (!user.password || !(await comparePassword(currentPassword, user.password)))) {
    throw new AppError(403, "Senha atual incorreta");
  }

  const normalizedEmail = normalizeUserEmail(email);

  if (normalizedEmail === normalizeUserEmail(user.email)) {
    throw new AppError(
      400,
      "O novo e-mail deve ser diferente do e-mail atual",
    );
  }

  const emailOwner = await prisma.user.findFirst({
    where: {
      email: {
        equals: normalizedEmail,
        mode: "insensitive",
      },
      NOT: {
        id: user.id,
      },
    },
    select: {
      id: true,
    },
  });

  if (emailOwner) {
    throw emailAlreadyInUseError();
  }

  const existingEmailChange = user.pendingEmailChange;

  if (
    existingEmailChange?.resendAvailableAt &&
    existingEmailChange.resendAvailableAt > now
  ) {
    throw new AppError(
      429,
      `Aguarde ${getWaitSeconds(
        existingEmailChange.resendAvailableAt,
        now,
      )} segundos antes de solicitar outro código`,
    );
  }

  const code = generateEmailVerificationCode();
  const currentCode = staff ? generateEmailVerificationCode() : null;
  const codeHash = hashEmailVerificationCode(
    normalizedEmail,
    currentCode ? `${currentCode}:${code}` : code,
  );
  const expiresAt = new Date(
    now.getTime() + EMAIL_VERIFICATION_CODE_TTL_MS,
  );
  const resendAvailableAt = new Date(
    now.getTime() +
      EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  );

  let pendingEmailChangeId = existingEmailChange?.id;

  try {
    if (existingEmailChange) {
      const updateResult =
        await prisma.pendingCitizenEmailChange.updateMany({
          where: {
            id: existingEmailChange.id,
            userId: user.id,
            resendAvailableAt: {
              lte: now,
            },
          },
          data: {
            newEmail: normalizedEmail,
            codeHash,
            attempts: 0,
            expiresAt,
            resendAvailableAt,
          },
        });

      if (updateResult.count !== 1) {
        throw new AppError(
          429,
          "Aguarde antes de solicitar outro código",
        );
      }
    } else {
      const pendingEmailChange =
        await prisma.pendingCitizenEmailChange.create({
          data: {
            userId: user.id,
            newEmail: normalizedEmail,
            codeHash,
            expiresAt,
            resendAvailableAt,
          },
          select: {
            id: true,
          },
        });

      pendingEmailChangeId = pendingEmailChange.id;
    }
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw new AppError(
        429,
        "Aguarde antes de solicitar outro código",
      );
    }

    throw error;
  }

  try {
    if (currentCode) {
      await Promise.all([
        sendStaffCurrentEmailChangeCode(user.email, currentCode),
        sendCitizenEmailChangeCode(normalizedEmail, code, "painel"),
      ]);
    } else {
      await sendCitizenEmailChangeCode(normalizedEmail, code);
    }
  } catch {
    if (pendingEmailChangeId) {
      await prisma.pendingCitizenEmailChange.updateMany({
        where: {
          id: pendingEmailChangeId,
          codeHash,
        },
        data: {
          resendAvailableAt: new Date(),
        },
      });
    }

    throw new AppError(
      502,
      "Não foi possível enviar o código de alteração de e-mail. Tente novamente.",
    );
  }

  return {
    message: staff
      ? "Códigos enviados para o e-mail atual e o novo e-mail"
      : "Código de confirmação enviado para o novo e-mail",
    email: normalizedEmail,
    expiresInSeconds: EMAIL_VERIFICATION_CODE_TTL_MS / 1000,
    resendAvailableInSeconds:
      EMAIL_VERIFICATION_RESEND_COOLDOWN_MS / 1000,
  };
}

export async function confirmMyEmailChangeService({
  userId,
  code,
  currentEmailCode,
}: ConfirmMyEmailChangeData) {
  const now = new Date();
  const staff = currentEmailCode !== undefined;

  const pendingEmailChange =
    await prisma.pendingCitizenEmailChange.findUnique({
      where: {
        userId,
      },
      include: {
        user: {
          select: {
            id: true,
            role: true,
            isActive: true,
            accountStatus: true,
          },
        },
      },
    });

  if (!pendingEmailChange) {
    throw invalidEmailChangeCodeError();
  }

  if (
    !pendingEmailChange.user.isActive ||
    !canChangeEmail(pendingEmailChange.user.role, staff) ||
    pendingEmailChange.user.accountStatus !==
      UserAccountStatus.ACTIVE
  ) {
    throw new AppError(403, "Conta indisponível");
  }

  if (pendingEmailChange.expiresAt <= now) {
    throw new AppError(
      400,
      "Código expirado. Solicite um novo código.",
    );
  }

  if (
    pendingEmailChange.attempts >=
    EMAIL_VERIFICATION_MAX_ATTEMPTS
  ) {
    throw new AppError(
      429,
      "Código bloqueado por excesso de tentativas. Solicite um novo código.",
    );
  }

  const attemptClaim =
    await prisma.pendingCitizenEmailChange.updateMany({
      where: {
        id: pendingEmailChange.id,
        userId,
        codeHash: pendingEmailChange.codeHash,
        expiresAt: {
          gt: now,
        },
        attempts: {
          lt: EMAIL_VERIFICATION_MAX_ATTEMPTS,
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

  const codeMatches = matchesEmailVerificationCode(
    pendingEmailChange.newEmail,
    code,
    pendingEmailChange.codeHash,
    currentEmailCode,
  );

  if (!codeMatches) {
    const attemptsRemaining =
      EMAIL_VERIFICATION_MAX_ATTEMPTS -
      pendingEmailChange.attempts -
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

  const confirmedAt = new Date();
  let confirmedEmail = pendingEmailChange.newEmail;

  try {
    await prisma.$transaction(async (transaction) => {
      const currentPendingEmailChange =
        await transaction.pendingCitizenEmailChange.findUnique({
          where: {
            id: pendingEmailChange.id,
          },
          include: {
            user: {
              select: {
                id: true,
                role: true,
                isActive: true,
                accountStatus: true,
              },
            },
          },
        });

      if (
        !currentPendingEmailChange ||
        currentPendingEmailChange.userId !== userId ||
        currentPendingEmailChange.newEmail !==
          pendingEmailChange.newEmail ||
        currentPendingEmailChange.codeHash !==
          pendingEmailChange.codeHash ||
        currentPendingEmailChange.expiresAt <= new Date()
      ) {
        throw new AppError(
          409,
          "O código foi atualizado ou expirou. Tente novamente.",
        );
      }

      if (
        !currentPendingEmailChange.user.isActive ||
        !canChangeEmail(currentPendingEmailChange.user.role, staff) ||
        currentPendingEmailChange.user.role !== pendingEmailChange.user.role ||
        currentPendingEmailChange.user.accountStatus !==
          UserAccountStatus.ACTIVE
      ) {
        throw new AppError(403, "Conta indisponível");
      }

      const emailOwner = await transaction.user.findFirst({
        where: {
          email: {
            equals: currentPendingEmailChange.newEmail,
            mode: "insensitive",
          },
          NOT: {
            id: userId,
          },
        },
        select: {
          id: true,
        },
      });

      if (emailOwner) {
        throw emailAlreadyInUseError();
      }

      const userUpdate = await transaction.user.updateMany({
        where: {
          id: userId,
          role: currentPendingEmailChange.user.role,
          isActive: true,
          accountStatus: UserAccountStatus.ACTIVE,
        },
        data: {
          email: currentPendingEmailChange.newEmail,
          emailVerifiedAt: confirmedAt,
          ...(staff && { sessionVersion: { increment: 1 } }),
        },
      });

      if (userUpdate.count !== 1) {
        throw new AppError(403, "Conta indisponível");
      }

      confirmedEmail = currentPendingEmailChange.newEmail;

      if (staff) {
        await transaction.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: confirmedAt },
        });
        await transaction.passwordRecovery.deleteMany({ where: { userId } });
      }

      await transaction.pendingSocialAuthentication.deleteMany({
        where: {
          targetUserId: userId,
        },
      });

      const deletionResult =
        await transaction.pendingCitizenEmailChange.deleteMany({
          where: {
            id: currentPendingEmailChange.id,
            userId,
            codeHash: currentPendingEmailChange.codeHash,
          },
        });

      if (deletionResult.count !== 1) {
        throw new AppError(
          409,
          "A solicitação de alteração de e-mail foi atualizada. Tente novamente.",
        );
      }
    });
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw emailAlreadyInUseError();
    }

    throw error;
  }

  return {
    message: "E-mail alterado com sucesso",
    email: confirmedEmail,
  };
}

export async function changeMyPasswordService({
  userId,
  currentPassword,
  newPassword,
}: ChangeMyPasswordData) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      password: true,
      isActive: true,
    },
  });

  if (!user || !user.isActive) {
    throw new Error("Usuário inválido ou inativo");
  }

  if (!user.password) {
    throw new Error(
      "Esta conta utiliza login social e não possui uma senha cadastrada",
    );
  }

  const currentPasswordIsValid = await comparePassword(
    currentPassword,
    user.password,
  );

  if (!currentPasswordIsValid) {
    throw new Error("Senha atual incorreta");
  }

  const newPasswordIsCurrent = await comparePassword(
    newPassword,
    user.password,
  );

  if (newPasswordIsCurrent) {
    throw new Error("A nova senha deve ser diferente da senha atual");
  }

  const passwordHash = await hashPassword(newPassword);

  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: {
        password: passwordHash,
        sessionVersion: {
          increment: 1,
        },
      },
    }),
    prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    }),
  ]);

  return {
    message: "Senha alterada com sucesso",
  };
}
