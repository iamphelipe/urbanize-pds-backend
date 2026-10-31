import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { UserRole } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import { listUsersService, updateUserService } from "../src/services/userService";

const originals = {
  findMany: prisma.user.findMany,
  count: prisma.user.count,
  findFirst: prisma.user.findFirst,
  findUnique: prisma.user.findUnique,
  transaction: prisma.$transaction,
};

afterEach(() => {
  prisma.user.findMany = originals.findMany;
  prisma.user.count = originals.count;
  prisma.user.findFirst = originals.findFirst;
  prisma.user.findUnique = originals.findUnique;
  prisma.$transaction = originals.transaction;
});

function selectFields(row: Record<string, unknown>, select: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(select).filter((key) => select[key] === true || (select[key] && row[key] === null)).map((key) => [key, row[key]]));
}

function mockUser(birthDate: Date | null) {
  const row: Record<string, unknown> = {
    id: "citizen", name: "Cidadão de teste", email: "citizen@test.invalid", phone: "62999999999",
    cpf: null, birthDate, role: UserRole.CITIZEN, isActive: true,
    municipalityId: "city", municipality: null, departmentId: null, department: null,
    sessionVersion: 0, createdAt: new Date("2026-01-01T00:00:00.000Z"), password: "never-return-this",
  };
  prisma.user.findMany = (async (args: any) => [selectFields(row, args.select)]) as unknown as typeof prisma.user.findMany;
  prisma.user.count = (async () => 1) as unknown as typeof prisma.user.count;
  prisma.user.findFirst = (async () => ({ id: "admin" })) as unknown as typeof prisma.user.findFirst;
  prisma.user.findUnique = (async () => row) as unknown as typeof prisma.user.findUnique;
  prisma.$transaction = (async (callback: any) => callback({
    user: {
      updateMany: async ({ data }: any) => { Object.assign(row, data); return { count: 1 }; },
      findUnique: async ({ select }: any) => selectFields(row, select),
    },
  })) as unknown as typeof prisma.$transaction;
  return row;
}

test("RT-D03: a listagem devolve a data de nascimento para preencher a edição", async () => {
  mockUser(new Date("2000-02-29T00:00:00.000Z"));
  const response = JSON.parse(JSON.stringify(await listUsersService({ page: 1, limit: 10 })));
  assert.equal(response.data[0].birthDate, "2000-02-29T00:00:00.000Z");
  // É a mesma conversão usada pelo input type=date do EditUserModal.
  assert.equal(response.data[0].birthDate.slice(0, 10), "2000-02-29");
  assert.equal(Object.prototype.hasOwnProperty.call(response.data[0], "password"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(response.data[0], "sessionVersion"), false);
});

test("usuário sem data de nascimento continua com valor nulo na listagem", async () => {
  mockUser(null);
  const response = await listUsersService({});
  assert.equal(response.data[0].birthDate, null);
});

test("RT-D03: salvar, listar e reabrir preserva a data, inclusive ao editar outro campo", async () => {
  const row = mockUser(null);
  const requester = { userId: "citizen", adminId: "admin", requesterRole: UserRole.ADMIN };
  const updated = await updateUserService({ ...requester, birthDate: "1998-05-23" });
  assert.equal(updated.birthDate?.toISOString(), "1998-05-23T00:00:00.000Z");
  assert.equal((row.birthDate as Date).toISOString(), "1998-05-23T00:00:00.000Z");
  await updateUserService({ ...requester, name: "Nome atualizado" });
  const response = JSON.parse(JSON.stringify(await listUsersService({})));
  assert.equal(response.data[0].name, "Nome atualizado");
  assert.equal(response.data[0].birthDate.slice(0, 10), "1998-05-23");
});
