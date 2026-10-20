import assert from "node:assert/strict";
import { test } from "node:test";
import { registerSchema, completeGoogleRegistrationSchema } from "../src/validators/authValidator";

const citizen = { name: "Cidadão Teste", email: "cpf-optional@test.local", password: "OptionalCpfSecure!2026", birthDate: "1990-01-01" };
const social = { name: citizen.name, continuationToken: "a".repeat(64), birthDate: citizen.birthDate };

for (const [label, schema, base] of [["email", registerSchema, citizen], ["social", completeGoogleRegistrationSchema, social]] as const) {
  test(`${label}: CPF omission, null and empty values are optional`, () => {
    assert.equal(schema.parse(base).cpf, undefined);
    for (const cpf of [undefined, null, "", "   "]) {
      assert.equal(schema.parse({ ...base, cpf }).cpf, undefined);
    }
  });
  test(`${label}: validates a CPF when provided`, () => {
    assert.equal(schema.parse({ ...base, cpf: " 12345678901 " }).cpf, "12345678901");
    for (const cpf of ["123", "123456789012", "abcdefghijk", 12345678901]) {
      assert.equal(schema.safeParse({ ...base, cpf }).success, false);
    }
  });
}
