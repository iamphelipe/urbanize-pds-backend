import {
  MunicipalityStatus,
  UserAccountStatus,
  UserRole,
} from "@prisma/client";
import jwt from "jsonwebtoken";
import type { JwtPayload as JsonWebTokenPayload } from "jsonwebtoken";

import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";

interface AccessTokenPayload extends JsonWebTokenPayload {
  id: string;
  role: string;
  sessionVersion: number;
}

export interface AuthenticatedUserContext {
  id: string;
  role: UserRole;
  municipalityId: string | undefined;
  departmentId: string | undefined;
}

export interface AuthenticatedUserSessionContext
  extends AuthenticatedUserContext {
  sessionVersion: number;
}

export interface AuthenticatedSessionClaims {
  id: string;
  role: string;
  sessionVersion: number;
}

function isAccessTokenPayload(
  decoded: string | JsonWebTokenPayload,
): decoded is AccessTokenPayload {
  return (
    typeof decoded !== "string" &&
    typeof decoded.id === "string" &&
    typeof decoded.role === "string" &&
    Number.isInteger(decoded.sessionVersion) &&
    decoded.sub === decoded.id
  );
}

export async function authenticateUserSession(
  claims: AuthenticatedSessionClaims,
): Promise<AuthenticatedUserSessionContext> {
  const user = await prisma.user.findUnique({
    where: {
      id: claims.id,
    },
    select: {
      id: true,
      role: true,
      municipalityId: true,
      isActive: true,
      accountStatus: true,
      departmentId: true,
      sessionVersion: true,
      temporaryPasswordExpiresAt: true,
      municipality: {
        select: {
          status: true,
        },
      },
      department: {
        select: {
          isActive: true,
        },
      },
    },
  });

  if (!user || !user.isActive) {
    throw new AppError(401, "Usuário inválido ou inativo");
  }

  if (user.accountStatus !== UserAccountStatus.ACTIVE) {
    throw new AppError(401, "Conta indisponível");
  }

  if (user.temporaryPasswordExpiresAt) {
    throw new AppError(401, "Troque a senha temporária no painel web");
  }

  if (claims.role !== user.role) {
    throw new AppError(401, "Token incompatível com o cargo atual");
  }

  if (claims.sessionVersion !== user.sessionVersion) {
    throw new AppError(401, "Sessão inválida ou expirada");
  }

  if (
    user.role !== UserRole.ADMIN &&
    user.role !== UserRole.CITIZEN &&
    (!user.municipality ||
      user.municipality.status !== MunicipalityStatus.ACTIVE)
  ) {
    throw new AppError(403, "Município inativo");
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

  return {
    id: user.id,
    role: user.role,
    municipalityId: user.municipalityId ?? undefined,
    departmentId: user.departmentId ?? undefined,
    sessionVersion: user.sessionVersion,
  };
}

export async function authenticateAccessToken(
  token: string,
): Promise<AuthenticatedUserSessionContext> {
  let decoded: string | JsonWebTokenPayload;

  try {
    decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new AppError(401, "Token expirado");
    }

    throw new AppError(401, "Token inválido");
  }

  if (!isAccessTokenPayload(decoded)) {
    throw new AppError(401, "Token inválido");
  }

  return authenticateUserSession(decoded);
}
