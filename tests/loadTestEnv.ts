import fs from "node:fs";
import path from "node:path";

import dotenv from "dotenv";

import { validateTestDatabase } from "./testDatabaseSafety";

export { validateTestDatabase } from "./testDatabaseSafety";

const envPath = path.resolve(process.cwd(), ".env.test");

if (fs.existsSync(envPath)) {
  const loadResult = dotenv.config({
    path: envPath,
    override: true,
    quiet: true,
  });

  if (loadResult.error) {
    throw loadResult.error;
  }
}

export const testDatabaseIdentity =
  validateTestDatabase(
    process.env.DATABASE_URL,
    process.env.NODE_ENV,
    process.env.ALLOW_REMOTE_TEST_DATABASE_RESET,
  );
