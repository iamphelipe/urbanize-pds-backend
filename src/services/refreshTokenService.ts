import crypto from "crypto";
import {
  MunicipalityStatus,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";
import type { Prisma } from "@prisma/client";

import { env } from "../config/env";
import { prisma } from "../lib/prisma";

type RefreshTokenRepository = Pick<
  Prisma.TransactionClient,
  "refreshToken"
>;

function getRefreshTokenExpiresAt() {
  return new Date(
    Date.now() +
      env.REFRESH_TOKEN_EXPIRES_DAYS *
        24 *
        60 *
        60 *
        1000,
  );
}

export function generateRefreshToken() {
  return crypto.randomBytes(64).toString("hex");
}

export function hashRefreshToken(token: string) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

async function createRefreshTokenWithRepository(
  repository: RefreshTokenRepository,
  userId: string,
) {
  const token = generateRefreshToken();
  const tokenHash = hashRefreshToken(token);

  await repository.refreshToken.create({
    data: {
      tokenHash,
      userId,
      expiresAt: getRefreshTokenExpiresAt(),
    },
  });

  return token;
}

export async function createRefreshToken(userId: string) {
  return createRefreshTokenWithRepository(
    prisma,
    userId,
  );
}

// Serialize login with a password reset so an old password cannot mint a
// refresh token after the Admin has already revoked the previous sessions.
export async function createRefreshTokenForPasswordLogin(userId: string, sessionVersion: number) {
  return prisma.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "User"
      WHERE id = ${userId} AND "sessionVersion" = ${sessionVersion}
        AND "isActive" AND "accountStatus" = 'ACTIVE' AND "temporaryPasswordExpiresAt" IS NULL
      FOR UPDATE
    `;
    return current ? createRefreshTokenWithRepository(tx, userId) : null;
  });
}

export async function findValidRefreshToken(token: string) {
  const tokenHash = hashRefreshToken(token);

  const storedToken = await prisma.refreshToken.findFirst({
    where: {
      tokenHash,
      revokedAt: null,
      expiresAt: {
        gt: new Date(),
      },
      user: {
        isActive: true,
        temporaryPasswordExpiresAt: null,
        accountStatus: UserAccountStatus.ACTIVE,
      },
    },
    include: {
      user: {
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
      },
    },
  });

  return storedToken;
}

export async function revokeRefreshToken(token: string) {
  const tokenHash = hashRefreshToken(token);

  await prisma.refreshToken.updateMany({
    where: {
      tokenHash,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
    },
  });
}

async function revokeAllUserRefreshTokensWithRepository(
  repository: RefreshTokenRepository,
  userId: string,
) {
  await repository.refreshToken.updateMany({
    where: {
      userId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
    },
  });
}

export async function revokeAllUserRefreshTokens(
  userId: string,
) {
  await revokeAllUserRefreshTokensWithRepository(
    prisma,
    userId,
  );
}

export async function rotateRefreshToken(token: string) {
  const tokenHash = hashRefreshToken(token);

  return prisma.$transaction(async (tx) => {
    const storedToken = await tx.refreshToken.findFirst({
      where: {
        tokenHash,
      },
      include: {
        user: {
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
        },
      },
    });

    if (!storedToken) {
      return null;
    }

    const now = new Date();

    if (storedToken.revokedAt) {
      await revokeAllUserRefreshTokensWithRepository(
        tx,
        storedToken.userId,
      );

      return null;
    }

    if (storedToken.expiresAt <= now) {
      await tx.refreshToken.updateMany({
        where: {
          id: storedToken.id,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });

      return null;
    }

    if (!storedToken.user.isActive || storedToken.user.temporaryPasswordExpiresAt) {
      await revokeAllUserRefreshTokensWithRepository(
        tx,
        storedToken.userId,
      );

      return null;
    }

    if (
      storedToken.user.accountStatus !==
      UserAccountStatus.ACTIVE
    ) {
      await revokeAllUserRefreshTokensWithRepository(
        tx,
        storedToken.userId,
      );

      return null;
    }

    if (
      storedToken.user.role !== UserRole.ADMIN &&
      storedToken.user.role !== UserRole.CITIZEN &&
      (!storedToken.user.municipality ||
        storedToken.user.municipality.status !==
          MunicipalityStatus.ACTIVE)
    ) {
      await revokeAllUserRefreshTokensWithRepository(
        tx,
        storedToken.userId,
      );

      return null;
    }

    if (
      (storedToken.user.role ===
        UserRole.DEPARTMENT_MANAGER ||
        storedToken.user.role === UserRole.EXECUTOR) &&
      (!storedToken.user.department ||
        !storedToken.user.department.isActive)
    ) {
      await revokeAllUserRefreshTokensWithRepository(
        tx,
        storedToken.userId,
      );

      return null;
    }

    const claimedToken =
      await tx.refreshToken.updateMany({
        where: {
          id: storedToken.id,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });

    if (claimedToken.count !== 1) {
      await revokeAllUserRefreshTokensWithRepository(
        tx,
        storedToken.userId,
      );

      return null;
    }

    const newRefreshToken =
      await createRefreshTokenWithRepository(
        tx,
        storedToken.userId,
      );

    return {
      user: storedToken.user,
      refreshToken: newRefreshToken,
    };
  });
}
