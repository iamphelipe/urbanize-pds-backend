import { createStaffPasswordChangeTicket } from "./staffTemporaryPasswordService";
import { prisma } from "../lib/prisma";
import { hashPassword } from "../utils/hash";
import {
  isUserIdentityConflict,
  normalizeUserEmail,
  userIdentityConflictMessage,
} from "../utils/userIdentity";
import jwt from "jsonwebtoken";
import { comparePassword } from "../utils/hash";
import type { SignOptions } from "jsonwebtoken";
import {
  UserAccountStatus,
  UserRole,
  type User,
} from "@prisma/client";
import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import { cpfSchema } from "../validators/cpfValidator";
import {
  createRefreshToken,
  createRefreshTokenForPasswordLogin,
  revokeRefreshToken,
  rotateRefreshToken,
} from "./refreshTokenService";
import {
  EMAIL_VERIFICATION_CODE_TTL_MS,
  EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  generateEmailVerificationCode,
  hashEmailVerificationCode,
  EMAIL_VERIFICATION_MAX_ATTEMPTS,
  matchesEmailVerificationCode,
} from "../utils/emailVerificationCode";
import { sendCitizenEmailVerificationCode } from "./mailService";
import {
  CITIZEN_MINIMUM_AGE_MESSAGE,
  isAtLeastCitizenMinimumAge,
  parseDateOnlyToUtc,
} from "../utils/citizenAge";

interface RegisterUserData {
  name: string;
  email: string;
  password: string;
  phone?: string;
  cpf: string;
  birthDate: string;
}

async function registerUser(data: RegisterUserData) {
  const normalizedEmail = normalizeUserEmail(data.email);
  const { cpf } = data;
  const now = new Date();
  const birthDate = parseDateOnlyToUtc(data.birthDate);

  if (!isAtLeastCitizenMinimumAge(birthDate, now)) {
    throw new AppError(400, CITIZEN_MINIMUM_AGE_MESSAGE);
  }

  const userAlreadyExists = await prisma.user.findFirst({
    where: {
      OR: [
        {
          email: {
            equals: normalizedEmail,
            mode: "insensitive",
          },
        },
        { cpf },
      ],
    },
    select: {
      id: true,
    },
  });

  if (userAlreadyExists) {
    throw new AppError(409, userIdentityConflictMessage);
  }

  await prisma.pendingCitizenRegistration.deleteMany({
    where: {
      expiresAt: {
        lte: now,
      },
    },
  });

  const existingPendingRegistration =
    await prisma.pendingCitizenRegistration.findFirst({
      where: {
        OR: [
          {
            email: normalizedEmail,
          },
          { cpf },
        ],
      },
    });

  if (existingPendingRegistration) {
    const emailBelongsToAnotherCpf =
      existingPendingRegistration.email === normalizedEmail &&
      existingPendingRegistration.cpf !== cpf &&
      cpfSchema.safeParse(existingPendingRegistration.cpf).success;

    if (emailBelongsToAnotherCpf) {
      throw new AppError(409, userIdentityConflictMessage);
    }

    const samePassword = await comparePassword(
      data.password,
      existingPendingRegistration.hashedPassword,
    );

    if (!samePassword) {
      throw new AppError(409, userIdentityConflictMessage);
    }

    if (existingPendingRegistration.resendAvailableAt > now) {
      const waitSeconds = Math.max(
        1,
        Math.ceil(
          (existingPendingRegistration.resendAvailableAt.getTime() -
            now.getTime()) /
            1000,
        ),
      );

      throw new AppError(
        429,
        `Aguarde ${waitSeconds} segundos antes de solicitar outro código`,
      );
    }
  }

  const code = generateEmailVerificationCode();

  const codeHash = hashEmailVerificationCode(normalizedEmail, code);

  const hashedPassword = await hashPassword(data.password);

  const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_CODE_TTL_MS);

  const resendAvailableAt = new Date(
    now.getTime() + EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  );

  let pendingRegistrationId = existingPendingRegistration?.id;

  try {
    if (existingPendingRegistration) {
      const updateResult = await prisma.pendingCitizenRegistration.updateMany({
        where: {
          id: existingPendingRegistration.id,
          resendAvailableAt: {
            lte: now,
          },
        },
        data: {
          name: data.name,
          email: normalizedEmail,
          hashedPassword,
          phone: data.phone,
          cpf,
          birthDate,
          codeHash,
          attempts: 0,
          expiresAt,
          resendAvailableAt,
        },
      });

      if (updateResult.count !== 1) {
        throw new AppError(429, "Aguarde antes de solicitar outro código");
      }
    } else {
      const pendingRegistration =
        await prisma.pendingCitizenRegistration.create({
          data: {
            name: data.name,
            email: normalizedEmail,
            hashedPassword,
            phone: data.phone,
            cpf,
            birthDate,
            codeHash,
            expiresAt,
            resendAvailableAt,
          },
        });

      pendingRegistrationId = pendingRegistration.id;
    }
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw new AppError(409, userIdentityConflictMessage);
    }

    throw error;
  }

  try {
    await sendCitizenEmailVerificationCode(normalizedEmail, code);
  } catch {
    if (pendingRegistrationId) {
      await prisma.pendingCitizenRegistration.updateMany({
        where: {
          id: pendingRegistrationId,
          codeHash,
        },
        data: {
          resendAvailableAt: new Date(),
        },
      });
    }

    throw new AppError(
      502,
      "Não foi possível enviar o código de verificação. Tente novamente.",
    );
  }

  return {
    message: "Código de verificação enviado para o e-mail",
    email: normalizedEmail,
    expiresInSeconds: EMAIL_VERIFICATION_CODE_TTL_MS / 1000,
    resendAvailableInSeconds: EMAIL_VERIFICATION_RESEND_COOLDOWN_MS / 1000,
  };
}

async function resendCitizenEmailVerification(email: string) {
  const normalizedEmail = normalizeUserEmail(email);
  const now = new Date();

  const response = {
    message:
      "Se houver um cadastro pendente para este e-mail, um novo código será enviado.",
    email: normalizedEmail,
    expiresInSeconds: EMAIL_VERIFICATION_CODE_TTL_MS / 1000,
    resendAvailableInSeconds: EMAIL_VERIFICATION_RESEND_COOLDOWN_MS / 1000,
  };

  const pendingRegistration =
    await prisma.pendingCitizenRegistration.findUnique({
      where: {
        email: normalizedEmail,
      },
    });

  if (!pendingRegistration) {
    return response;
  }

  if (pendingRegistration.resendAvailableAt > now) {
    const waitSeconds = Math.max(
      1,
      Math.ceil(
        (pendingRegistration.resendAvailableAt.getTime() - now.getTime()) /
          1000,
      ),
    );

    throw new AppError(
      429,
      `Aguarde ${waitSeconds} segundos antes de solicitar outro código`,
    );
  }

  const code = generateEmailVerificationCode();

  const codeHash = hashEmailVerificationCode(normalizedEmail, code);

  const expiresAt = new Date(now.getTime() + EMAIL_VERIFICATION_CODE_TTL_MS);

  const resendAvailableAt = new Date(
    now.getTime() + EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  );

  const updateResult = await prisma.pendingCitizenRegistration.updateMany({
    where: {
      id: pendingRegistration.id,
      resendAvailableAt: {
        lte: now,
      },
    },
    data: {
      codeHash,
      attempts: 0,
      expiresAt,
      resendAvailableAt,
    },
  });

  if (updateResult.count !== 1) {
    throw new AppError(429, "Aguarde antes de solicitar outro código");
  }

  try {
    await sendCitizenEmailVerificationCode(normalizedEmail, code);
  } catch {
    await prisma.pendingCitizenRegistration.updateMany({
      where: {
        id: pendingRegistration.id,
        codeHash,
      },
      data: {
        resendAvailableAt: new Date(),
      },
    });

    throw new AppError(
      502,
      "Não foi possível reenviar o código de verificação. Tente novamente.",
    );
  }

  return response;
}

export function generateAccessToken(user: {
  id: string;
  role: string;
  sessionVersion: number;
}) {
  const jwtOptions: SignOptions = {
    algorithm: "HS256",
    expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"],
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    subject: user.id,
  };

  return jwt.sign(
    {
      id: user.id,
      role: user.role,
      sessionVersion: user.sessionVersion,
    },
    env.JWT_SECRET,
    jwtOptions,
  );
}

async function verifyCitizenEmailRegistration(email: string, code: string) {
  const normalizedEmail = normalizeUserEmail(email);
  const now = new Date();

  const pendingRegistration =
    await prisma.pendingCitizenRegistration.findUnique({
      where: {
        email: normalizedEmail,
      },
    });

  if (!pendingRegistration) {
    throw new AppError(400, "Código de verificação inválido ou expirado");
  }

  if (pendingRegistration.expiresAt <= now) {
    throw new AppError(400, "Código expirado. Solicite um novo código.");
  }

  if (pendingRegistration.attempts >= EMAIL_VERIFICATION_MAX_ATTEMPTS) {
    throw new AppError(
      429,
      "Código bloqueado por excesso de tentativas. Solicite um novo código.",
    );
  }

  const attemptClaim = await prisma.pendingCitizenRegistration.updateMany({
    where: {
      id: pendingRegistration.id,
      codeHash: pendingRegistration.codeHash,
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
      "O código foi atualizado. Use o código mais recente.",
    );
  }

  const codeMatches = matchesEmailVerificationCode(
    normalizedEmail,
    code,
    pendingRegistration.codeHash,
  );

  if (!codeMatches) {
    const attemptsRemaining =
      EMAIL_VERIFICATION_MAX_ATTEMPTS - pendingRegistration.attempts - 1;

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

  let user: User;

  try {
    user = await prisma.$transaction(async (transaction) => {
      const currentPendingRegistration =
        await transaction.pendingCitizenRegistration.findUnique({
          where: {
            id: pendingRegistration.id,
          },
        });

      if (
        !currentPendingRegistration ||
        currentPendingRegistration.codeHash !== pendingRegistration.codeHash ||
        currentPendingRegistration.expiresAt <= new Date()
      ) {
        throw new AppError(
          409,
          "O código foi atualizado ou expirou. Tente novamente.",
        );
      }

      if (
        !currentPendingRegistration.birthDate ||
        !isAtLeastCitizenMinimumAge(
          currentPendingRegistration.birthDate,
          new Date(),
        )
      ) {
        throw new AppError(400, CITIZEN_MINIMUM_AGE_MESSAGE);
      }

      const cpf = cpfSchema.safeParse(currentPendingRegistration.cpf);
      if (!cpf.success) {
        throw new AppError(400, "CPF ausente ou inválido. Volte ao cadastro e informe um CPF válido.");
      }

      const userAlreadyExists = await transaction.user.findFirst({
        where: {
          OR: [
            {
              email: normalizedEmail,
            },
            { cpf: cpf.data },
          ],
        },
        select: {
          id: true,
        },
      });

      if (userAlreadyExists) {
        throw new AppError(409, userIdentityConflictMessage);
      }

      const createdUser = await transaction.user.create({
        data: {
          name: currentPendingRegistration.name,
          email: normalizedEmail,
          password: currentPendingRegistration.hashedPassword,
          phone: currentPendingRegistration.phone,
          cpf: cpf.data,
          birthDate: currentPendingRegistration.birthDate,
          role: UserRole.CITIZEN,
          emailVerifiedAt: new Date(),
        },
      });

      const deletionResult =
        await transaction.pendingCitizenRegistration.deleteMany({
          where: {
            id: currentPendingRegistration.id,
            codeHash: currentPendingRegistration.codeHash,
          },
        });

      if (deletionResult.count !== 1) {
        throw new AppError(
          409,
          "Não foi possível concluir a verificação. Tente novamente.",
        );
      }

      return createdUser;
    });
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw new AppError(409, userIdentityConflictMessage);
    }

    throw error;
  }

  const accessToken = generateAccessToken(user);
  const refreshToken = await createRefreshToken(user.id);

  return {
    token: accessToken,
    accessToken,
    refreshToken,
    nextStep: "ADDRESS_SETUP" as const,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      municipalityId: user.municipalityId,
      departmentId: user.departmentId,
      department: null,
    },
  };
}

async function loginUser(email: string, password: string, panel = false) {
  const normalizedEmail = normalizeUserEmail(email);

  const user = await prisma.user.findUnique({
    where: {
      email: normalizedEmail,
    },
    include: {
      municipality: {
        select: {
          id: true,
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
    },
  });

  if (!user) {
    const pendingRegistration =
      await prisma.pendingCitizenRegistration.findUnique({
        where: {
          email: normalizedEmail,
        },
        select: {
          hashedPassword: true,
        },
      });

    if (pendingRegistration) {
      const pendingPasswordMatches = await comparePassword(
        password,
        pendingRegistration.hashedPassword,
      );

      if (pendingPasswordMatches) {
        throw new AppError(
          403,
          "E-mail ainda não verificado. Confirme o código enviado antes de entrar.",
        );
      }
    }

    throw new AppError(401, "E-mail ou senha inválidos");
  }

  if (!user.password) {
    throw new AppError(401, "E-mail ou senha inválidos");
  }

  const passwordMatch = await comparePassword(password, user.password);

  if (!passwordMatch) {
    throw new AppError(401, "E-mail ou senha inválidos");
  }

  if (!user.isActive) {
    throw new AppError(
      403,
      "Usuário inativo. Entre em contato com o administrador",
    );
  }

  if (user.accountStatus !== UserAccountStatus.ACTIVE) {
    throw new AppError(
      403,
      "Conta com exclusão agendada. Use o link enviado por e-mail para reativá-la.",
    );
  }

  if (user.role === UserRole.CITIZEN && !user.emailVerifiedAt) {
    throw new AppError(403, "E-mail do cidadão ainda não foi verificado");
  }

  if (
    user.role !== UserRole.ADMIN &&
    user.role !== UserRole.CITIZEN &&
    (!user.municipality || user.municipality.status !== "ACTIVE")
  ) {
    throw new AppError(
      403,
      "Município inativo. Entre em contato com o administrador",
    );
  }

  if (
    (user.role === UserRole.DEPARTMENT_MANAGER ||
      user.role === UserRole.EXECUTOR) &&
    (!user.department || !user.department.isActive)
  ) {
    throw new AppError(
      403,
      "Acesso negado: usuário não está vinculado a uma secretaria ativa",
    );
  }

  if (user.temporaryPasswordExpiresAt) {
    const ticket = createStaffPasswordChangeTicket({
      id: user.id, role: user.role, sessionVersion: user.sessionVersion,
      temporaryPasswordExpiresAt: user.temporaryPasswordExpiresAt,
    });
    if (!panel) throw new AppError(403, "Entre no painel web para trocar a senha temporária.");
    return { passwordChangeRequired: true as const, ticket };
  }

  const accessToken = generateAccessToken(user);
  const refreshToken = await createRefreshTokenForPasswordLogin(user.id, user.sessionVersion);
  if (!refreshToken) throw new AppError(401, "A sessão mudou. Entre novamente.");

  return {
    passwordChangeRequired: false as const,
    token: accessToken,
    accessToken,
    refreshToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      municipalityId: user.municipalityId,
      departmentId: user.departmentId,
      department: user.department,
    },
  };
}

async function refreshUserSession(refreshToken: string) {
  const rotatedToken = await rotateRefreshToken(refreshToken);

  if (!rotatedToken) {
    throw new Error("Refresh token inválido ou expirado");
  }

  const accessToken = generateAccessToken(rotatedToken.user);

  return {
    token: accessToken,
    accessToken,
    refreshToken: rotatedToken.refreshToken,
    user: {
      id: rotatedToken.user.id,
      name: rotatedToken.user.name,
      email: rotatedToken.user.email,
      role: rotatedToken.user.role,
      municipalityId: rotatedToken.user.municipalityId,
      departmentId: rotatedToken.user.departmentId,
      department: rotatedToken.user.department,
    },
  };
}

async function logoutUser(refreshToken?: string) {
  if (!refreshToken) {
    return;
  }

  await revokeRefreshToken(refreshToken);
}

export {
  registerUser,
  verifyCitizenEmailRegistration,
  loginUser,
  refreshUserSession,
  logoutUser,
  resendCitizenEmailVerification,
};
