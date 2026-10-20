import "dotenv/config";

import { PrismaClient, UserRole } from "@prisma/client";
import { z } from "zod";

import { hashPassword } from "../src/utils/hash";
import { normalizeUserEmail } from "../src/utils/userIdentity";
import { newPasswordSchema } from "../src/validators/passwordValidator";

const prisma = new PrismaClient();

const seedAdminEmailSchema = z
  .string()
  .trim()
  .email("SEED_ADMIN_EMAIL deve ser um e-mail válido")
  .max(180)
  .transform(normalizeUserEmail);

const seedAdminCreationSchema = z
  .object({
    password: newPasswordSchema,
    cpf: z
      .string()
      .trim()
      .regex(
        /^\d{11}$/,
        "SEED_ADMIN_CPF deve conter exatamente 11 dígitos",
      ),
  })
  .strict();

function formatValidationIssues(error: z.ZodError) {
  return error.issues
    .map((issue) => {
      const path = issue.path.join(".") || "valor";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

async function main() {
  const emailResult = seedAdminEmailSchema.safeParse(
    process.env.SEED_ADMIN_EMAIL,
  );

  if (!emailResult.success) {
    throw new Error(
      `Configuração do seed inválida: ${formatValidationIssues(
        emailResult.error,
      )}`,
    );
  }

  const adminEmail = emailResult.data;

  const existingUser = await prisma.user.findUnique({
    where: {
      email: adminEmail,
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
    },
  });

  if (existingUser) {
    if (existingUser.role !== UserRole.ADMIN) {
      throw new Error(
        "SEED_ADMIN_EMAIL já pertence a um usuário que não é administrador",
      );
    }

    console.log(
      "Administrador já existente. O seed não alterou senha, cargo ou status.",
    );
    console.log(existingUser);
    return;
  }

  const creationResult = seedAdminCreationSchema.safeParse({
    password: process.env.SEED_ADMIN_PASSWORD,
    cpf: process.env.SEED_ADMIN_CPF,
  });

  if (!creationResult.success) {
    throw new Error(
      `Configuração do seed inválida: ${formatValidationIssues(
        creationResult.error,
      )}`,
    );
  }

  const passwordHash = await hashPassword(
    creationResult.data.password,
  );

  const admin = await prisma.user.create({
    data: {
      name: "Administrador Urbanize",
      email: adminEmail,
      password: passwordHash,
      cpf: creationResult.data.cpf,
      role: UserRole.ADMIN,
      isActive: true,
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
    },
  });

  console.log("Administrador inicial criado com sucesso.");
  console.log(admin);
}

main()
  .catch((error) => {
    console.error("Erro ao executar seed:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
