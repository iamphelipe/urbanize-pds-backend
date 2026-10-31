import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { ZodError } from "zod";
import * as validators from "../src/validators/municipalityValidator";

const officialStates = "AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" ");
const invalidStates = ["XX", "xx", "ZZ", "BR", "12", "G0", "", " ", "G", "GOO", "Goiás", null, 12, {}, []];

test("cadastro, edição e disponibilidade aceitam todas as UFs oficiais e normalizam a sigla", () => {
  for (const state of officialStates) {
    const input = ` ${state.toLowerCase()} `;
    assert.equal(validators.createMunicipalitySchema.parse({ name: "Cidade de teste", state: input }).state, state);
    assert.equal(validators.updateMunicipalitySchema.parse({ state: input }).state, state);
    assert.equal(validators.municipalityAvailabilityQuerySchema.parse({ city: "Cidade de teste", state: input }).state, state);
  }
});

test("RT-D01: UFs inexistentes ou malformadas são rejeitadas em cadastro e edição", () => {
  for (const state of invalidStates) {
    const result = validators.createMunicipalitySchema.safeParse({ name: "QA Reteste Valora", state });
    assert.equal(result.success, false, `Cadastro aceitou ${JSON.stringify(state)}`);
    if (!result.success) assert.equal(result.error.issues[0]?.path[0], "state");
    assert.equal(validators.updateMunicipalitySchema.safeParse({ state }).success, false);
    assert.equal(validators.municipalityAvailabilityQuerySchema.safeParse({ city: "Cidade", state }).success, false);
  }
  assert.equal(validators.createMunicipalitySchema.safeParse({ name: "Cidade" }).success, false);
});

test("atualização apenas de nome ou status continua permitida sem reenviar UF", () => {
  assert.equal(validators.updateMunicipalitySchema.safeParse({ name: "Novo nome" }).success, true);
  assert.equal(validators.updateMunicipalitySchema.safeParse({ status: "INACTIVE" }).success, true);
});

test("RT-D01: os controllers rejeitam XX antes de chamar o serviço de persistência", async () => {
  const calls: unknown[] = [];
  const testModule = { exports: {} as Record<string, (...args: unknown[]) => Promise<unknown>> };
  const source = readFileSync(require.resolve("../src/controllers/municipalityController"), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  new Function("module", "exports", "require", outputText)(testModule, testModule.exports, (id: string) => {
    if (id === "../validators/municipalityValidator") return validators;
    if (id === "../services/municipalityService") return {
      createMunicipality: async (...args: unknown[]) => { calls.push(args); },
      updateMunicipality: async (...args: unknown[]) => { calls.push(args); },
    };
    throw new Error(`Dependência inesperada: ${id}`);
  });
  const response = { status: () => { throw new Error("Resposta de sucesso inesperada"); } };
  for (const state of ["XX", "xx", "BR", "12"]) {
    await assert.rejects(() => testModule.exports.create({ body: { name: "QA Reteste Valora", state } }, response), ZodError);
    await assert.rejects(() => testModule.exports.update({ params: { id: "11111111-1111-4111-8111-111111111111" }, body: { state } }, response), ZodError);
  }
  assert.equal(calls.length, 0);
});
