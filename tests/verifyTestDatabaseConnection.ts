import { PrismaClient } from "@prisma/client";

import { testDatabaseIdentity } from "./loadTestEnv";

interface ConnectedDatabaseIdentity {
  database: string;
  schema: string;
}

export async function verifyTestDatabaseConnection() {
  const prisma = new PrismaClient();

  try {
    const rows = await prisma.$queryRaw<ConnectedDatabaseIdentity[]>`
      SELECT
        current_database()::text AS database,
        current_schema()::text AS schema
    `;
    const connectedIdentity = rows[0];

    if (
      !connectedIdentity ||
      connectedIdentity.database !== testDatabaseIdentity.database ||
      connectedIdentity.schema !== testDatabaseIdentity.schema
    ) {
      throw new Error(
        "Proteção de testes: identidade conectada difere da DATABASE_URL validada",
      );
    }

    return testDatabaseIdentity;
  } finally {
    await prisma.$disconnect();
  }
}
