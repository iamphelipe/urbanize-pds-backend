import { randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { UserAccountStatus, UserRole } from "@prisma/client";
import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import { comparePassword, hashPassword } from "../utils/hash";

const staffRoles: UserRole[] = ["MANAGER", "DEPARTMENT_MANAGER", "EXECUTOR"];
const ticketAudience = `${env.JWT_AUDIENCE}:temporary-password`;
const invalidTicket = () => new AppError(401, "A troca de senha expirou. Entre novamente com a senha temporária.");

export async function issueStaffTemporaryPassword(userId: string) {
  const temporaryPassword = randomBytes(24).toString("base64url");
  const password = await hashPassword(temporaryPassword);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  await prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: {
        id: userId, role: { in: staffRoles }, isActive: true, accountStatus: UserAccountStatus.ACTIVE,
      },
      data: {
        password, temporaryPasswordExpiresAt: expiresAt,
        sessionVersion: { increment: 1 },
      },
    });
    if (!updated.count) throw new AppError(404, "Usuário ativo elegível não encontrado.");
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null }, data: { revokedAt: new Date() },
    });
    await tx.passwordRecovery.deleteMany({ where: { userId } });
  });

  return { temporaryPassword, expiresAt };
}

export function createStaffPasswordChangeTicket(user: {
  id: string; role: UserRole; sessionVersion: number; temporaryPasswordExpiresAt: Date;
}) {
  if (!staffRoles.includes(user.role)) throw invalidTicket();
  const expiresAt = Math.min(
    Math.floor(user.temporaryPasswordExpiresAt.getTime() / 1000),
    Math.floor(Date.now() / 1000) + 10 * 60,
  );
  if (expiresAt <= Math.floor(Date.now() / 1000)) {
    throw new AppError(401, "Senha temporária expirada. Solicite outra ao Administrador.");
  }
  return jwt.sign({ version: user.sessionVersion, exp: expiresAt }, env.JWT_SECRET, {
    algorithm: "HS256", issuer: env.JWT_ISSUER, audience: ticketAudience, subject: user.id,
  });
}

export async function changeStaffTemporaryPassword(ticket: string, newPassword: string) {
  let claims;
  try {
    claims = jwt.verify(ticket, env.JWT_SECRET, {
      algorithms: ["HS256"], issuer: env.JWT_ISSUER, audience: ticketAudience,
    });
  } catch {
    throw invalidTicket();
  }

  if (typeof claims === "string" || typeof claims.sub !== "string" || !Number.isInteger(claims.version)) {
    throw invalidTicket();
  }

  const where = {
    id: claims.sub,
    sessionVersion: claims.version as number,
    role: { in: staffRoles },
    isActive: true,
    accountStatus: UserAccountStatus.ACTIVE,
    temporaryPasswordExpiresAt: { gt: new Date() },
  };
  const user = await prisma.user.findFirst({ where, select: { password: true } });
  if (!user?.password) throw invalidTicket();
  if (await comparePassword(newPassword, user.password)) {
    throw new AppError(400, "A nova senha deve ser diferente da senha temporária.");
  }

  const password = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { ...where, temporaryPasswordExpiresAt: { gt: new Date() } },
      data: { password, temporaryPasswordExpiresAt: null, sessionVersion: { increment: 1 } },
    });
    if (!updated.count) throw invalidTicket();
    await tx.refreshToken.updateMany({
      where: { userId: where.id, revokedAt: null }, data: { revokedAt: new Date() },
    });
    await tx.passwordRecovery.deleteMany({ where: { userId: where.id } });
  });
}
