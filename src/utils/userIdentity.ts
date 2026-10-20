import { Prisma } from "@prisma/client";

export const userIdentityConflictMessage =
  "Usuário já cadastrado com este e-mail ou CPF";

export function normalizeUserEmail(email: string) {
  return email.trim().toLowerCase();
}

export function isUserIdentityConflict(
  error: unknown,
) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}