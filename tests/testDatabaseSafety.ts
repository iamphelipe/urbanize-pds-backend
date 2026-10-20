const remoteResetConfirmationValue =
  "RESET_AUTHORIZED_REMOTE_TEST_DATABASE";

export function validateTestDatabase(
  databaseUrlValue: string | undefined,
  nodeEnv: string | undefined,
  remoteResetConfirmation?: string,
) {
  if (nodeEnv !== "test") {
    throw new Error(
      "Proteção de testes: NODE_ENV deve ser exatamente test",
    );
  }

  if (!databaseUrlValue) {
    throw new Error(
      "Proteção de testes: DATABASE_URL não definida",
    );
  }

  let databaseUrl: URL;

  try {
    databaseUrl = new URL(databaseUrlValue);
  } catch {
    throw new Error(
      "Proteção de testes: DATABASE_URL inválida",
    );
  }

  if (
    databaseUrl.protocol !== "postgresql:" &&
    databaseUrl.protocol !== "postgres:"
  ) {
    throw new Error(
      "Proteção de testes: DATABASE_URL deve usar PostgreSQL",
    );
  }

  const database = decodeURIComponent(
    databaseUrl.pathname.replace(/^\//, ""),
  );
  const schema = databaseUrl.searchParams.get("schema") ?? "public";
  const hostname = databaseUrl.hostname.toLowerCase();
  const localHostnames = new Set(["localhost", "127.0.0.1", "[::1]"]);
  const isLocal = localHostnames.has(hostname);
  const targetIdentity = `${hostname}/${database}/${schema}`.toLowerCase();

  if (
    targetIdentity.includes("urbanize-prod") ||
    targetIdentity.includes("production") ||
    targetIdentity.includes("producao") ||
    targetIdentity.includes("produção") ||
    /(^|[._/-])prod(?:[._/-]|$)/.test(targetIdentity)
  ) {
    throw new Error(
      "Proteção de testes: DATABASE_URL possui marcador de produção",
    );
  }

  if (!/^urbanize_test(?:_|$)/i.test(database)) {
    throw new Error(
      "Proteção de testes: o banco deve ser urbanize_test ou iniciar com urbanize_test_",
    );
  }

  if (!/^urbanize_test(?:_|$)/i.test(schema)) {
    throw new Error(
      "Proteção de testes: o schema deve ser urbanize_test ou iniciar com urbanize_test_",
    );
  }

  if (
    !isLocal &&
    remoteResetConfirmation !== remoteResetConfirmationValue
  ) {
    throw new Error(
      "Proteção de testes: banco remoto exige confirmação explícita de reset",
    );
  }

  return {
    database,
    schema,
    hostname,
    port: databaseUrl.port || "5432",
    isLocal,
  };
}
