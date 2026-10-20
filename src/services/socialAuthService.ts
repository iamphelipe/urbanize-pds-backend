import {
  AuthProvider,
  Prisma,
  SocialAuthFlow,
  UserAccountStatus,
  UserRole,
  type User,
} from "@prisma/client";

import {
  CITIZEN_MINIMUM_AGE_MESSAGE,
  isAtLeastCitizenMinimumAge,
  parseDateOnlyToUtc,
} from "../utils/citizenAge";
import {
  isUserIdentityConflict,
  userIdentityConflictMessage,
} from "../utils/userIdentity";

import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import {
  generateSocialAuthContinuationToken,
  generateSocialAuthLinkCode,
  hashSocialAuthContinuationToken,
  hashSocialAuthLinkCode,
  SOCIAL_AUTH_ACCOUNT_LINK_TTL_MS,
  SOCIAL_AUTH_REGISTRATION_TTL_MS,
  SOCIAL_AUTH_RESEND_COOLDOWN_MS,
  matchesSocialAuthLinkCode,
  SOCIAL_AUTH_MAX_ATTEMPTS,
} from "../utils/socialAuthSecurity";
import { generateAccessToken } from "./authService";
import {
  verifyGoogleIdToken,
  type VerifiedGoogleIdentity,
} from "./googleIdentityService";
import { sendCitizenSocialAccountLinkCode } from "./mailService";
import { createRefreshToken } from "./refreshTokenService";

type SocialSessionUser = Pick<
  User,
  | "id"
  | "name"
  | "email"
  | "role"
  | "isActive"
  | "accountStatus"
  | "sessionVersion"
  | "emailVerifiedAt"
  | "municipalityId"
  | "departmentId"
>;

export interface VerifiedSocialIdentity extends VerifiedGoogleIdentity {
  providerRefreshTokenEncrypted?: string;
}

type GoogleIdentityVerifier = (
  idToken: string,
) => Promise<VerifiedSocialIdentity>;

function assertCitizenCanUseSocialAuth(
  user: SocialSessionUser,
  requireVerifiedEmail: boolean,
) {
  if (user.role !== UserRole.CITIZEN) {
    throw new AppError(
      403,
      "O login social está disponível somente para cidadãos",
    );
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

  if (requireVerifiedEmail && !user.emailVerifiedAt) {
    throw new AppError(
      403,
      "E-mail do cidadão ainda não foi verificado",
    );
  }
}

async function createCitizenMobileSession(
  user: SocialSessionUser,
) {
  assertCitizenCanUseSocialAuth(user, true);

  const accessToken = generateAccessToken(user);
  const refreshToken = await createRefreshToken(user.id);

  return {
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
      department: null,
    },
  };
}

function getWaitSeconds(date: Date, now: Date) {
  return Math.max(
    1,
    Math.ceil(
      (date.getTime() - now.getTime()) / 1000,
    ),
  );
}

async function startExistingAccountLink(
  user: SocialSessionUser,
  identity: VerifiedSocialIdentity,
  now: Date,
  provider: AuthProvider,
) {
  assertCitizenCanUseSocialAuth(user, false);

  const existingUserIdentity =
    await prisma.userAuthIdentity.findUnique({
      where: {
        userId_provider: {
          userId: user.id,
          provider,
        },
      },
      select: {
        id: true,
      },
    });

  if (existingUserIdentity) {
    throw new AppError(
      409,
      `Esta conta Urbanize já está vinculada a outro login de ${provider === AuthProvider.APPLE ? "Apple" : "Google"}`,
    );
  }

  const existingPending =
    await prisma.pendingSocialAuthentication.findUnique({
      where: {
        provider_providerSubject: {
          provider,
          providerSubject: identity.subject,
        },
      },
    });

  const continuationToken =
    generateSocialAuthContinuationToken();

  const continuationTokenHash =
    hashSocialAuthContinuationToken(
      continuationToken,
    );

  const code = generateSocialAuthLinkCode();

  const verificationCodeHash = hashSocialAuthLinkCode(
    provider,
    identity.subject,
    identity.email,
    code,
  );

  const expiresAt = new Date(
    now.getTime() + SOCIAL_AUTH_ACCOUNT_LINK_TTL_MS,
  );

  const resendAvailableAt = new Date(
    now.getTime() + SOCIAL_AUTH_RESEND_COOLDOWN_MS,
  );

  let pendingId: string;

  if (existingPending) {
    const updateResult =
      await prisma.pendingSocialAuthentication.updateMany({
        where: {
          id: existingPending.id,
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
          providerEmail: identity.email,
          providerName: identity.name,
          providerRefreshTokenEncrypted: identity.providerRefreshTokenEncrypted,
          flow: SocialAuthFlow.ACCOUNT_LINK,
          continuationTokenHash,
          verificationCodeHash,
          attempts: 0,
          expiresAt,
          resendAvailableAt,
          targetUserId: user.id,
        },
      });

    if (updateResult.count !== 1) {
      if (
        existingPending.resendAvailableAt &&
        existingPending.resendAvailableAt > now
      ) {
        throw new AppError(
          429,
          `Aguarde ${getWaitSeconds(
            existingPending.resendAvailableAt,
            now,
          )} segundos antes de solicitar outro código`,
        );
      }

      throw new AppError(
        409,
        "A vinculação foi atualizada. Tente novamente.",
      );
    }

    pendingId = existingPending.id;
  } else {
    try {
      const createdPending =
        await prisma.pendingSocialAuthentication.create({
          data: {
            provider,
            providerSubject: identity.subject,
            providerEmail: identity.email,
            providerName: identity.name,
            providerRefreshTokenEncrypted: identity.providerRefreshTokenEncrypted,
            flow: SocialAuthFlow.ACCOUNT_LINK,
            continuationTokenHash,
            verificationCodeHash,
            expiresAt,
            resendAvailableAt,
            targetUserId: user.id,
          },
          select: {
            id: true,
          },
        });

      pendingId = createdPending.id;
    } catch (error) {
      if (
        error instanceof
          Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new AppError(
          429,
          "Aguarde antes de solicitar outro código",
        );
      }

      throw error;
    }
  }

  try {
    await sendCitizenSocialAccountLinkCode(
      user.email,
      code,
      provider === AuthProvider.APPLE ? "Apple" : "Google",
    );
  } catch {
    await prisma.pendingSocialAuthentication.deleteMany({
      where: {
        id: pendingId,
        continuationTokenHash,
      },
    });

    throw new AppError(
      502,
      "Não foi possível enviar o código de vinculação. Tente novamente.",
    );
  }

  return {
    nextStep: "VERIFY_ACCOUNT_LINK" as const,
    continuationToken,
    email: user.email,
    expiresInSeconds:
      SOCIAL_AUTH_ACCOUNT_LINK_TTL_MS / 1000,
    resendAvailableInSeconds:
      SOCIAL_AUTH_RESEND_COOLDOWN_MS / 1000,
  };
}

async function startNewCitizenRegistration(
  identity: VerifiedSocialIdentity,
  now: Date,
  provider: AuthProvider,
) {
  const continuationToken =
    generateSocialAuthContinuationToken();

  const continuationTokenHash =
    hashSocialAuthContinuationToken(
      continuationToken,
    );

  const expiresAt = new Date(
    now.getTime() + SOCIAL_AUTH_REGISTRATION_TTL_MS,
  );

  await prisma.pendingSocialAuthentication.upsert({
    where: {
      provider_providerSubject: {
        provider,
        providerSubject: identity.subject,
      },
    },
    create: {
      provider,
      providerSubject: identity.subject,
      providerEmail: identity.email,
      providerName: identity.name,
      providerRefreshTokenEncrypted: identity.providerRefreshTokenEncrypted,
      flow: SocialAuthFlow.REGISTRATION,
      continuationTokenHash,
      expiresAt,
    },
    update: {
      providerEmail: identity.email,
      providerName: identity.name,
      providerRefreshTokenEncrypted: identity.providerRefreshTokenEncrypted,
      flow: SocialAuthFlow.REGISTRATION,
      continuationTokenHash,
      verificationCodeHash: null,
      attempts: 0,
      expiresAt,
      resendAvailableAt: null,
      targetUserId: null,
    },
  });

  return {
    nextStep: "COMPLETE_REGISTRATION" as const,
    continuationToken,
    expiresInSeconds:
      SOCIAL_AUTH_REGISTRATION_TTL_MS / 1000,
    profile: {
      name: identity.name ?? "",
      email: identity.email,
    },
  };
}

export async function startSocialAuthentication(
  idToken: string,
  verifyIdentity: GoogleIdentityVerifier,
  provider: AuthProvider,
) {
  const identity = await verifyIdentity(idToken);
  const now = new Date();

  await prisma.pendingSocialAuthentication.deleteMany({
    where: {
      expiresAt: {
        lte: now,
      },
    },
  });

  const existingIdentity =
    await prisma.userAuthIdentity.findUnique({
      where: {
        provider_providerSubject: {
          provider,
          providerSubject: identity.subject,
        },
      },
      include: {
        user: true,
      },
    });

  if (existingIdentity) {
    assertCitizenCanUseSocialAuth(
      existingIdentity.user,
      true,
    );

    if (
      existingIdentity.providerEmail !== identity.email ||
      identity.providerRefreshTokenEncrypted !== undefined
    ) {
      await prisma.userAuthIdentity.update({
        where: {
          id: existingIdentity.id,
        },
        data: {
          providerEmail: identity.email,
          providerRefreshTokenEncrypted: identity.providerRefreshTokenEncrypted,
        },
      });
    }

    const session = await createCitizenMobileSession(
      existingIdentity.user,
    );

    return {
      nextStep: "AUTHENTICATED" as const,
      ...session,
    };
  }

  const userWithSameEmail = await prisma.user.findUnique({
    where: {
      email: identity.email,
    },
  });

  if (userWithSameEmail) {
    return startExistingAccountLink(
      userWithSameEmail,
      identity,
      now,
      provider,
    );
  }

  return startNewCitizenRegistration(identity, now, provider);
}

export interface CompleteGoogleRegistrationData {
  continuationToken: string;
  name: string;
  cpf?: string;
  birthDate: string;
  phone?: string;
}

export async function completeSocialRegistration(
  data: CompleteGoogleRegistrationData,
  provider: AuthProvider,
) {
  const cpf = data.cpf ?? null;
  const continuationTokenHash =
    hashSocialAuthContinuationToken(
      data.continuationToken,
    );

  const now = new Date();

  const pending =
    await prisma.pendingSocialAuthentication.findUnique({
      where: {
        continuationTokenHash,
      },
    });

  if (
    !pending ||
    pending.provider !== provider ||
    pending.flow !== SocialAuthFlow.REGISTRATION ||
    pending.expiresAt <= now
  ) {
    throw new AppError(
      400,
      "Sessão de cadastro social inválida ou expirada",
    );
  }

  const birthDate = parseDateOnlyToUtc(data.birthDate);

  if (!isAtLeastCitizenMinimumAge(birthDate, now)) {
    throw new AppError(
      400,
      CITIZEN_MINIMUM_AGE_MESSAGE,
    );
  }

  let user: User;

  try {
    user = await prisma.$transaction(
      async (transaction) => {
        const currentPending =
          await transaction.pendingSocialAuthentication.findUnique({
            where: {
              id: pending.id,
            },
          });

        if (
          !currentPending ||
          currentPending.provider !==
            provider ||
          currentPending.flow !==
            SocialAuthFlow.REGISTRATION ||
          currentPending.continuationTokenHash !==
            continuationTokenHash ||
          currentPending.expiresAt <= new Date()
        ) {
          throw new AppError(
            409,
            "A sessão de cadastro foi atualizada ou expirou",
          );
        }

        const deletionClaim =
          await transaction.pendingSocialAuthentication.deleteMany({
            where: {
              id: currentPending.id,
              continuationTokenHash,
              provider,
              flow: SocialAuthFlow.REGISTRATION,
              expiresAt: {
                gt: new Date(),
              },
            },
          });

        if (deletionClaim.count !== 1) {
          throw new AppError(
            409,
            "Não foi possível concluir o cadastro. Tente novamente.",
          );
        }

        const userAlreadyExists =
          await transaction.user.findFirst({
            where: {
              OR: [
                {
                  email: currentPending.providerEmail,
                },
                ...(cpf ? [{ cpf }] : []),
              ],
            },
            select: {
              id: true,
            },
          });

        if (userAlreadyExists) {
          throw new AppError(
            409,
            userIdentityConflictMessage,
          );
        }

        const createdUser =
          await transaction.user.create({
            data: {
              name: data.name,
              email: currentPending.providerEmail,
              password: null,
              phone: data.phone,
              cpf,
              birthDate,
              role: UserRole.CITIZEN,
              emailVerifiedAt: new Date(),
            },
          });

        await transaction.userAuthIdentity.create({
          data: {
            provider,
            providerSubject:
              currentPending.providerSubject,
            providerEmail:
              currentPending.providerEmail,
            providerRefreshTokenEncrypted: currentPending.providerRefreshTokenEncrypted,
            userId: createdUser.id,
          },
        });

        await transaction.pendingCitizenRegistration.deleteMany({
          where: {
            OR: [
              {
                email:
                  currentPending.providerEmail,
              },
              ...(cpf ? [{ cpf }] : []),
            ],
          },
        });

        return createdUser;
      },
    );
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw new AppError(
        409,
        userIdentityConflictMessage,
      );
    }

    throw error;
  }

  const session = await createCitizenMobileSession(user);

  return {
    nextStep: "ADDRESS_SETUP" as const,
    ...session,
  };
}

export async function verifySocialAccountLink(
  continuationToken: string,
  code: string,
  provider: AuthProvider,
) {
  const continuationTokenHash =
    hashSocialAuthContinuationToken(
      continuationToken,
    );

  const now = new Date();

  const pending =
    await prisma.pendingSocialAuthentication.findUnique({
      where: {
        continuationTokenHash,
      },
    });

  if (
    !pending ||
    pending.provider !== provider ||
    pending.flow !== SocialAuthFlow.ACCOUNT_LINK ||
    !pending.verificationCodeHash ||
    !pending.targetUserId ||
    pending.expiresAt <= now
  ) {
    throw new AppError(
      400,
      "Código de vinculação inválido ou expirado",
    );
  }

  if (pending.attempts >= SOCIAL_AUTH_MAX_ATTEMPTS) {
    throw new AppError(
      429,
      "Código bloqueado por excesso de tentativas. Solicite um novo código.",
    );
  }

  const attemptClaim =
    await prisma.pendingSocialAuthentication.updateMany({
      where: {
        id: pending.id,
        continuationTokenHash,
        verificationCodeHash:
          pending.verificationCodeHash,
        expiresAt: {
          gt: now,
        },
        attempts: {
          lt: SOCIAL_AUTH_MAX_ATTEMPTS,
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

  const codeMatches = matchesSocialAuthLinkCode(
    pending.provider,
    pending.providerSubject,
    pending.providerEmail,
    code,
    pending.verificationCodeHash,
  );

  if (!codeMatches) {
    const attemptsRemaining =
      SOCIAL_AUTH_MAX_ATTEMPTS -
      pending.attempts -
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

  let user: User;

  try {
    user = await prisma.$transaction(
      async (transaction) => {
        const currentPending =
          await transaction.pendingSocialAuthentication.findUnique({
            where: {
              id: pending.id,
            },
            include: {
              targetUser: true,
            },
          });

        if (
          !currentPending ||
          !currentPending.targetUser ||
          !currentPending.verificationCodeHash ||
          currentPending.provider !==
            provider ||
          currentPending.flow !==
            SocialAuthFlow.ACCOUNT_LINK ||
          currentPending.continuationTokenHash !==
            continuationTokenHash ||
          currentPending.verificationCodeHash !==
            pending.verificationCodeHash ||
          currentPending.expiresAt <= new Date()
        ) {
          throw new AppError(
            409,
            "O código foi atualizado ou expirou. Tente novamente.",
          );
        }

        assertCitizenCanUseSocialAuth(
          currentPending.targetUser,
          false,
        );

        if (
          currentPending.targetUser.email !==
          currentPending.providerEmail
        ) {
          throw new AppError(
            409,
            "O e-mail da conta foi alterado. Inicie a vinculação novamente.",
          );
        }

        const deletionClaim =
          await transaction.pendingSocialAuthentication.deleteMany({
            where: {
              id: currentPending.id,
              continuationTokenHash,
              verificationCodeHash:
                currentPending.verificationCodeHash,
              provider,
              flow: SocialAuthFlow.ACCOUNT_LINK,
              expiresAt: {
                gt: new Date(),
              },
            },
          });

        if (deletionClaim.count !== 1) {
          throw new AppError(
            409,
            "Não foi possível confirmar a vinculação. Tente novamente.",
          );
        }

        const identityConflict =
          await transaction.userAuthIdentity.findFirst({
            where: {
              OR: [
                {
                  provider,
                  providerSubject:
                    currentPending.providerSubject,
                },
                {
                  userId:
                    currentPending.targetUser.id,
                  provider,
                },
              ],
            },
            select: {
              id: true,
            },
          });

        if (identityConflict) {
          throw new AppError(
            409,
            "Não foi possível vincular esta conta ao login social",
          );
        }

        await transaction.userAuthIdentity.create({
          data: {
            provider,
            providerSubject:
              currentPending.providerSubject,
            providerEmail:
              currentPending.providerEmail,
            providerRefreshTokenEncrypted: currentPending.providerRefreshTokenEncrypted,
            userId: currentPending.targetUser.id,
          },
        });

        if (
          currentPending.targetUser.emailVerifiedAt
        ) {
          return currentPending.targetUser;
        }

        return transaction.user.update({
          where: {
            id: currentPending.targetUser.id,
          },
          data: {
            emailVerifiedAt: new Date(),
          },
        });
      },
    );
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw new AppError(
        409,
        "Não foi possível vincular esta conta ao login social",
      );
    }

    throw error;
  }

  const session = await createCitizenMobileSession(user);

  return {
    nextStep: "AUTHENTICATED" as const,
    ...session,
  };
}

export async function resendSocialAccountLinkCode(
  continuationToken: string,
  provider: AuthProvider,
) {
  const continuationTokenHash =
    hashSocialAuthContinuationToken(
      continuationToken,
    );

  const now = new Date();

  const pending =
    await prisma.pendingSocialAuthentication.findUnique({
      where: {
        continuationTokenHash,
      },
      include: {
        targetUser: true,
      },
    });

  if (
    !pending ||
    !pending.targetUser ||
    pending.provider !== provider ||
    pending.flow !== SocialAuthFlow.ACCOUNT_LINK ||
    pending.expiresAt <= now
  ) {
    throw new AppError(
      400,
      "Sessão de vinculação inválida ou expirada",
    );
  }

  assertCitizenCanUseSocialAuth(
    pending.targetUser,
    false,
  );

  if (
    pending.targetUser.email !==
    pending.providerEmail
  ) {
    throw new AppError(
      409,
      "O e-mail da conta foi alterado. Inicie a vinculação novamente.",
    );
  }

  if (
    pending.resendAvailableAt &&
    pending.resendAvailableAt > now
  ) {
    throw new AppError(
      429,
      `Aguarde ${getWaitSeconds(
        pending.resendAvailableAt,
        now,
      )} segundos antes de solicitar outro código`,
    );
  }

  const code = generateSocialAuthLinkCode();

  const verificationCodeHash = hashSocialAuthLinkCode(
    pending.provider,
    pending.providerSubject,
    pending.providerEmail,
    code,
  );

  const expiresAt = new Date(
    now.getTime() + SOCIAL_AUTH_ACCOUNT_LINK_TTL_MS,
  );

  const resendAvailableAt = new Date(
    now.getTime() + SOCIAL_AUTH_RESEND_COOLDOWN_MS,
  );

  const updateResult =
    await prisma.pendingSocialAuthentication.updateMany({
      where: {
        id: pending.id,
        continuationTokenHash,
        provider,
        flow: SocialAuthFlow.ACCOUNT_LINK,
        expiresAt: {
          gt: now,
        },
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
        verificationCodeHash,
        attempts: 0,
        expiresAt,
        resendAvailableAt,
      },
    });

  if (updateResult.count !== 1) {
    throw new AppError(
      409,
      "O código foi atualizado. Tente novamente.",
    );
  }

  try {
    await sendCitizenSocialAccountLinkCode(
      pending.targetUser.email,
      code,
      provider === AuthProvider.APPLE ? "Apple" : "Google",
    );
  } catch {
    await prisma.pendingSocialAuthentication.updateMany({
      where: {
        id: pending.id,
        verificationCodeHash,
      },
      data: {
        resendAvailableAt: new Date(),
      },
    });

    throw new AppError(
      502,
      "Não foi possível reenviar o código de vinculação. Tente novamente.",
    );
  }

  return {
    message: "Novo código de vinculação enviado",
    email: pending.targetUser.email,
    expiresInSeconds:
      SOCIAL_AUTH_ACCOUNT_LINK_TTL_MS / 1000,
    resendAvailableInSeconds:
      SOCIAL_AUTH_RESEND_COOLDOWN_MS / 1000,
  };
}

// Existing Google endpoints retain their public contract.
export function startGoogleAuthentication(idToken: string, verifyIdentity: GoogleIdentityVerifier = verifyGoogleIdToken) {
  return startSocialAuthentication(idToken, verifyIdentity, AuthProvider.GOOGLE);
}
export function completeGoogleRegistration(data: CompleteGoogleRegistrationData) {
  return completeSocialRegistration(data, AuthProvider.GOOGLE);
}
export function verifyGoogleAccountLink(continuationToken: string, code: string) {
  return verifySocialAccountLink(continuationToken, code, AuthProvider.GOOGLE);
}
export function resendGoogleAccountLinkCode(continuationToken: string) {
  return resendSocialAccountLinkCode(continuationToken, AuthProvider.GOOGLE);
}
