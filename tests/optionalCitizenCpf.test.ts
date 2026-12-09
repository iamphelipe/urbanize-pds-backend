import assert from "node:assert/strict";
import { test } from "node:test";
import { registerSchema, completeGoogleRegistrationSchema } from "../src/validators/authValidator";
import { createDepartmentManagerSchema, createExecutorSchema, createManagerSchema } from "../src/validators/managerValidator";

const citizen = { name: "Cidadão Teste", email: "cpf-optional@test.local", password: "OptionalCpfSecure!2026", birthDate: "1990-01-01" };
const social = { name: citizen.name, continuationToken: "a".repeat(64), birthDate: citizen.birthDate };

for (const [label, schema, base] of [["email", registerSchema, citizen], ["social", completeGoogleRegistrationSchema, social]] as const) {
  test(`${label}: rejects CPF omission, null and empty values`, () => {
    assert.equal(schema.safeParse(base).success, false);
    for (const cpf of [undefined, null, "", "   "]) {
      const result = schema.safeParse({ ...base, cpf });
      assert.equal(result.success, false);
      assert.deepEqual(result.error?.issues.map(issue => issue.path), [["cpf"]]);
    }
  });
  test(`${label}: validates the required CPF`, () => {
    assert.equal(schema.parse({ ...base, cpf: " 01234567890 " }).cpf, "01234567890");
    for (const cpf of ["123", "123456789012", "abcdefghijk", 12345678901, "00000000000", "11111111111", "52998224715", "52998224726"]) {
      assert.equal(schema.safeParse({ ...base, cpf }).success, false);
    }
  });
}

test("CPF é obrigatório e passa pela mesma validação nos três cadastros administrativos", () => {
  for (const [schema, extra] of [
    [createManagerSchema, { municipalityId: "1f1abcf6-1015-4c44-8e50-e148a7cf586e" }],
    [createDepartmentManagerSchema, {}],
    [createExecutorSchema, {}],
  ] as const) {
    const base = { name: citizen.name, email: citizen.email, password: citizen.password, ...extra };
    assert.equal(schema.parse({ ...base, cpf: "52998224725" }).cpf, "52998224725");
    for (const cpf of [undefined, null, "", "11111111111", "52998224726"]) {
      const result = schema.safeParse({ ...base, cpf });
      assert.equal(result.success, false);
      assert.deepEqual(result.error?.issues.map(issue => issue.path), [["cpf"]]);
    }
  }
});
