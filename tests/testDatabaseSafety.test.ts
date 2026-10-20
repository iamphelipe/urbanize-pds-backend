import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateTestDatabase } from "./testDatabaseSafety";

describe("test database reset protection", () => {
  it("accepts the dedicated local test schema", () => {
    assert.deepEqual(
      validateTestDatabase(
        "postgresql://test:test@localhost:5432/urbanize_test?schema=urbanize_test",
        "test",
        undefined,
      ),
      {
        database: "urbanize_test",
        schema: "urbanize_test",
        hostname: "localhost",
        port: "5432",
        isLocal: true,
      },
    );
  });

  it("rejects public, loosely named and production schemas", () => {
    for (const databaseUrl of [
      "postgresql://test:test@localhost:5432/urbanize_test?schema=public",
      "postgresql://test:test@localhost:5432/urbanize_test?schema=my_test_data",
      "postgresql://test:test@localhost:5432/urbanize?schema=urbanize_test",
      "postgresql://test:test@localhost:5432/urbanize-prod?schema=urbanize_test",
      "postgresql://test:test@production-db:5432/urbanize_test?schema=urbanize_test",
    ]) {
      assert.throws(() =>
        validateTestDatabase(databaseUrl, "test", undefined),
      );
    }
  });

  it("requires an exact confirmation before accepting a remote test host", () => {
    const databaseUrl =
      "postgresql://test:test@test-db.internal:5432/urbanize_test_ci?schema=urbanize_test_ci";

    assert.throws(
      () => validateTestDatabase(databaseUrl, "test", undefined),
      /confirmação explícita/,
    );
    assert.equal(
      validateTestDatabase(
        databaseUrl,
        "test",
        "RESET_AUTHORIZED_REMOTE_TEST_DATABASE",
      ).isLocal,
      false,
    );
  });

  it("rejects missing test mode and non-PostgreSQL URLs", () => {
    assert.throws(() =>
      validateTestDatabase(
        "postgresql://test:test@localhost:5432/urbanize_test?schema=urbanize_test",
        "development",
        undefined,
      ),
    );
    assert.throws(() =>
      validateTestDatabase(
        "mysql://test:test@localhost:3306/urbanize_test?schema=urbanize_test",
        "test",
        undefined,
      ),
    );
  });
});
