import { verifyTestDatabaseConnection } from "./verifyTestDatabaseConnection";

async function main() {
  const testDatabaseIdentity = await verifyTestDatabaseConnection();

  console.log({
    safeToReset: true,
    nodeEnv: process.env.NODE_ENV,
    database: testDatabaseIdentity.database,
    schema: testDatabaseIdentity.schema,
    hostname: testDatabaseIdentity.hostname,
    port: testDatabaseIdentity.port,
    isLocal: testDatabaseIdentity.isLocal,
  });
}

main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Falha ao verificar banco de testes",
  );
  process.exitCode = 1;
});
