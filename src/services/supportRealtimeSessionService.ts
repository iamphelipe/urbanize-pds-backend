import { randomUUID } from "node:crypto";

import { UserRole } from "@prisma/client";
import jwt from "jsonwebtoken";
import type {
  JwtPayload as JsonWebTokenPayload,
  SignOptions,
} from "jsonwebtoken";

import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import {
  authenticateAccessToken,
  authenticateUserSession,
  type AuthenticatedUserSessionContext,
} from "./accessTokenService";

const SUPPORT_REALTIME_SCOPE = "support:realtime";
const SUPPORT_REALTIME_AUDIENCE = `${env.JWT_AUDIENCE}:support-realtime`;

export const SUPPORT_REALTIME_SESSION_TTL_SECONDS = 60;

const supportRealtimeRoles = new Set<UserRole>([
  UserRole.CITIZEN,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.DEPARTMENT_MANAGER,
]);

interface SupportRealtimeTokenPayload extends JsonWebTokenPayload {
  id: string;
  role: string;
  sessionVersion: number;
  scope: typeof SUPPORT_REALTIME_SCOPE;
}

function isSupportRealtimeTokenPayload(
  decoded: string | JsonWebTokenPayload,
): decoded is SupportRealtimeTokenPayload {
  return (
    typeof decoded !== "string" &&
    decoded.scope === SUPPORT_REALTIME_SCOPE &&
    typeof decoded.id === "string" &&
    typeof decoded.role === "string" &&
    Number.isInteger(decoded.sessionVersion) &&
    decoded.sub === decoded.id
  );
}

function tokenClaims(session: AuthenticatedUserSessionContext) {
  return {
    id: session.id,
    role: session.role,
    sessionVersion: session.sessionVersion,
    scope: SUPPORT_REALTIME_SCOPE,
  };
}

export function createSupportRealtimeSession(
  session: AuthenticatedUserSessionContext,
) {
  if (!supportRealtimeRoles.has(session.role)) {
    throw new AppError(
      403,
      "Este perfil não participa diretamente do atendimento ao cidadão",
    );
  }

  const options: SignOptions = {
    algorithm: "HS256",
    expiresIn: SUPPORT_REALTIME_SESSION_TTL_SECONDS,
    issuer: env.JWT_ISSUER,
    audience: SUPPORT_REALTIME_AUDIENCE,
    subject: session.id,
    jwtid: randomUUID(),
  };

  return {
    token: jwt.sign(tokenClaims(session), env.JWT_SECRET, options),
    expiresInSeconds: SUPPORT_REALTIME_SESSION_TTL_SECONDS,
  };
}

export async function authenticateSupportRealtimeToken(token: string) {
  let decoded: string | JsonWebTokenPayload;

  try {
    decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: env.JWT_ISSUER,
      audience: SUPPORT_REALTIME_AUDIENCE,
    });
  } catch {
    throw new AppError(401, "Credencial de tempo real inválida ou expirada");
  }

  if (!isSupportRealtimeTokenPayload(decoded)) {
    throw new AppError(401, "Credencial de tempo real inválida ou expirada");
  }

  return authenticateUserSession(decoded);
}

export async function authenticateSupportSocketCredential(token: string) {
  const decoded = jwt.decode(token);

  if (
    decoded &&
    typeof decoded !== "string" &&
    decoded.scope === SUPPORT_REALTIME_SCOPE
  ) {
    return authenticateSupportRealtimeToken(token);
  }

  // Mantém compatibilidade com o aplicativo móvel, que já possui o access
  // token em armazenamento seguro e pode usá-lo diretamente no handshake.
  return authenticateAccessToken(token);
}
