import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { verifyTestDatabaseConnection } from "./verifyTestDatabaseConnection";

const prismaCliPath = path.resolve(
  process.cwd(),
  "node_modules",
  "prisma",
  "build",
  "index.js",
);

if (!fs.existsSync(prismaCliPath)) {
  throw new Error(
    "CLI local do Prisma não foi encontrado",
  );
}

async function main() {
  const testDatabaseIdentity = await verifyTestDatabaseConnection();

  console.log(
    `Preparando banco isolado: ${testDatabaseIdentity.hostname}:${testDatabaseIdentity.port}/${testDatabaseIdentity.database}/${testDatabaseIdentity.schema}`,
  );

  const result = spawnSync(
    process.execPath,
    [
      prismaCliPath,
      "migrate",
      "reset",
      "--force",
      "--skip-seed",
      "--skip-generate",
    ],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: "inherit",
      shell: false,
    },
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `Falha ao preparar o banco de testes (código ${
        result.status ?? "desconhecido"
      })`,
    );
  }
}

main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Falha ao preparar banco de testes",
  );
  process.exitCode = 1;
});
