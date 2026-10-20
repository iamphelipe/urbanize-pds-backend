import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { Prisma } from "@prisma/client";

import { AppError } from "../src/errors/AppError";
import { prisma } from "../src/lib/prisma";
import {
  createDepartmentManagerService,
  createExecutorService,
  createManagerService,
} from "../src/services/userService";
import { userIdentityConflictMessage } from "../src/utils/userIdentity";

const originalDepartmentFindFirst = prisma.department.findFirst;
const originalMunicipalityFindFirst = prisma.municipality.findFirst;
const originalUserFindFirst = prisma.user.findFirst;
const originalUserCreate = prisma.user.create;

afterEach(() => {
  prisma.department.findFirst = originalDepartmentFindFirst;
  prisma.municipality.findFirst = originalMunicipalityFindFirst;
  prisma.user.findFirst = originalUserFindFirst;
  prisma.user.create = originalUserCreate;
});

function mockAvailableIdentity() {
  prisma.department.findFirst = (async () => ({
    id: "department-id",
  })) as unknown as typeof prisma.department.findFirst;
  prisma.municipality.findFirst = (async () => ({
    id: "municipality-id",
  })) as unknown as typeof prisma.municipality.findFirst;
  prisma.user.findFirst = (async () =>
    null) as unknown as typeof prisma.user.findFirst;
}

function prismaUniqueConflict() {
  return new Prisma.PrismaClientKnownRequestError("internal database detail", {
    code: "P2002",
    clientVersion: "test",
    meta: { target: ["email"] },
  });
}

async function assertConflict(operation: () => Promise<unknown>) {
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.message, userIdentityConflictMessage);

    for (const internalDetail of [
      "P2002",
      "internal database detail",
      "stack",
      "target",
      "email",
      "test.invalid",
    ]) {
      assert.equal(error.message.includes(internalDetail), false);
    }

    return true;
  });
}

test("normalizes e-mail at the service boundary for administrative roles", async () => {
  mockAvailableIdentity();

  const persistedEmails: string[] = [];
  prisma.user.create = (async (args: any) => {
    persistedEmails.push(args.data.email);
    return { id: "user-id", email: args.data.email };
  }) as unknown as typeof prisma.user.create;

  await createManagerService({
    name: "Manager",
    email: "  Manager@Test.Invalid  ",
    password: "unit-test-password",
    cpf: "10000000001",
    municipalityId: "municipality-id",
  });
  await createExecutorService({
    name: "Executor",
    email: "  Executor@Test.Invalid  ",
    password: "unit-test-password",
    cpf: "10000000002",
    departmentManagerMunicipalityId: "municipality-id",
    departmentManagerDepartmentId: "department-id",
  });
  await createDepartmentManagerService({
    name: "Department manager",
    email: "  Department.Manager@Test.Invalid  ",
    password: "unit-test-password",
    cpf: "10000000003",
    managerMunicipalityId: "municipality-id",
    departmentId: "department-id",
  });

  assert.deepEqual(persistedEmails, [
    "manager@test.invalid",
    "executor@test.invalid",
    "department.manager@test.invalid",
  ]);
});

test("maps sequential administrative identity conflicts to HTTP 409", async () => {
  mockAvailableIdentity();
  prisma.user.findFirst = (async () => ({
    id: "existing-user-id",
  })) as unknown as typeof prisma.user.findFirst;
  prisma.user.create = (async () => {
    assert.fail("create must not run after a sequential identity conflict");
  }) as unknown as typeof prisma.user.create;

  await assertConflict(() =>
    createExecutorService({
      name: "Executor",
      email: " Existing@Test.Invalid ",
      password: "unit-test-password",
      cpf: "10000000004",
      departmentManagerMunicipalityId: "municipality-id",
      departmentManagerDepartmentId: "department-id",
    }),
  );
  await assertConflict(() =>
    createDepartmentManagerService({
      name: "Department manager",
      email: " Existing@Test.Invalid ",
      password: "unit-test-password",
      cpf: "10000000005",
      managerMunicipalityId: "municipality-id",
      departmentId: "department-id",
    }),
  );
});

test("maps concurrent executor identity conflicts to HTTP 409", async () => {
  mockAvailableIdentity();
  prisma.user.create = (async () => {
    throw prismaUniqueConflict();
  }) as unknown as typeof prisma.user.create;

  await assertConflict(() =>
    createExecutorService({
      name: "Executor",
      email: " Executor@Test.Invalid ",
      password: "unit-test-password",
      cpf: "10000000006",
      departmentManagerMunicipalityId: "municipality-id",
      departmentManagerDepartmentId: "department-id",
    }),
  );
});

test("maps concurrent department manager identity conflicts to HTTP 409", async () => {
  mockAvailableIdentity();
  prisma.user.create = (async () => {
    throw prismaUniqueConflict();
  }) as unknown as typeof prisma.user.create;

  await assertConflict(() =>
    createDepartmentManagerService({
      name: "Department manager",
      email: " Department.Manager@Test.Invalid ",
      password: "unit-test-password",
      cpf: "10000000007",
      managerMunicipalityId: "municipality-id",
      departmentId: "department-id",
    }),
  );
});

test("propagates non-P2002 errors from the new protected flows", async () => {
  mockAvailableIdentity();

  const unexpectedError = new Error("synthetic non-identity failure");
  prisma.user.create = (async () => {
    throw unexpectedError;
  }) as unknown as typeof prisma.user.create;

  const operations = [
    () =>
      createExecutorService({
        name: "Executor",
        email: " Executor@Test.Invalid ",
        password: "unit-test-password",
        cpf: "10000000008",
        departmentManagerMunicipalityId: "municipality-id",
        departmentManagerDepartmentId: "department-id",
      }),
    () =>
      createDepartmentManagerService({
        name: "Department manager",
        email: " Department.Manager@Test.Invalid ",
        password: "unit-test-password",
        cpf: "10000000009",
        managerMunicipalityId: "municipality-id",
        departmentId: "department-id",
      }),
  ];

  for (const operation of operations) {
    await assert.rejects(operation, (error) => error === unexpectedError);
  }
});
