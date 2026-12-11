import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { UserRole } from "@prisma/client";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/utils/hash";
import { generateAccessToken } from "../src/services/authService";
import { createRefreshToken } from "../src/services/refreshTokenService";

test("Admin gerencia secretarias e recupera acesso de servidores com troca obrigatória", async (t) => {
  const prefix = randomUUID().slice(0, 8);
  const cities: string[] = [];
  const users: string[] = [];
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await prisma.refreshToken.deleteMany({ where: { userId: { in: users } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      await prisma.department.deleteMany({ where: { municipalityId: { in: cities } } });
      await prisma.municipality.deleteMany({ where: { id: { in: cities } } });
    } finally { await prisma.$disconnect(); }
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const password = "Uma senha inicial forte para reteste";
  const newPassword = "Uma senha nova pessoal para esse reteste";
  const passwordHash = await hashPassword(password);

  async function city(name: string) {
    const { id } = await prisma.municipality.create({ data: { name: `${name} ${prefix}`, state: "GO" } });
    cities.push(id);
    return id;
  }
  async function actor(role: UserRole, municipalityId?: string, departmentId?: string) {
    const user = await prisma.user.create({ data: {
      role, municipalityId, departmentId, name: role,
      email: `${prefix}.${randomUUID()}@test.local`, password: passwordHash, emailVerifiedAt: new Date(),
    } });
    users.push(user.id);
    return { user, token: generateAccessToken(user) };
  }
  async function api(path: string, method = "GET", body?: object, token?: string) {
    const response = await fetch(base + path, {
      method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json(), cookies: response.headers.get("set-cookie") };
  }

  const municipalityId = await city("Município");
  const otherMunicipalityId = await city("Outro município");
  const admin = await actor("ADMIN");
  const manager = await actor("MANAGER", municipalityId);
  const citizen = await actor("CITIZEN");
  await prisma.citizenAddress.create({ data: {
    userId: citizen.user.id, street: "Rua de teste", district: "Centro", city: "Goiânia", state: "GO",
    number: "20", latitude: -16, longitude: -49,
  } });
  const addressPath = `/users/${citizen.user.id}/address`;
  assert.equal((await api(addressPath)).status, 401);
  assert.equal((await api(addressPath, "GET", undefined, manager.token)).status, 403);
  const address = await api(addressPath, "GET", undefined, admin.token);
  assert.equal(address.status, 200);
  assert.equal(address.body.address.street, "Rua de teste");
  assert.equal(address.body.address.city, "Goiânia");
  assert.equal(address.body.address.latitude, undefined);
  assert.equal(address.body.address.userId, undefined);
  assert.equal((await api(`/users/${manager.user.id}/address`, "GET", undefined, admin.token)).body.address, null);

  const created = await api("/departments", "POST", { name: "Secretaria alfa", municipalityId }, admin.token);
  assert.equal(created.status, 201);
  assert.equal(created.body.municipalityId, municipalityId);
  const newDepartment = await api("/departments", "POST", { name: "Secretaria beta", municipalityId }, admin.token);
  assert.equal(newDepartment.status, 201);
  const other = await api("/departments", "POST", { name: "Outra secretaria", municipalityId: otherMunicipalityId }, admin.token);
  assert.equal(other.status, 201);
  assert.equal((await api(`/departments/${other.body.id}`, "GET", undefined, manager.token)).status, 404);
  let cpf = String(randomInt(100000000, 999999999));
  for (const length of [9, 10]) {
    const sum = [...cpf].reduce((total, digit, index) => total + Number(digit) * (length + 1 - index), 0);
    const check = (sum * 10) % 11;
    cpf += check === 10 ? "0" : String(check);
  }
  const madeExecutor = await api("/users/executors", "POST", {
    name: "Executor novo", email: `${prefix}.executor@test.local`, password,
    cpf, departmentId: created.body.id,
  }, admin.token);
  if (madeExecutor.status === 201) users.push(madeExecutor.body.id);
  assert.equal(madeExecutor.status, 201, JSON.stringify(madeExecutor.body));
  assert.equal(madeExecutor.body.departmentId, created.body.id);
  const secretary = await actor("DEPARTMENT_MANAGER", municipalityId, created.body.id);
  const executor = await actor("EXECUTOR", municipalityId, created.body.id);
  const move = `/users/executors/${executor.user.id}/department`;
  assert.equal((await api(move, "PATCH", { departmentId: other.body.id }, admin.token)).status, 409);
  assert.equal((await api(move, "PATCH", { departmentId: newDepartment.body.id }, manager.token)).status, 403);
  assert.equal((await api(move, "PATCH", { departmentId: newDepartment.body.id }, admin.token)).status, 200);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: executor.user.id } })).departmentId, newDepartment.body.id);

  const cityCitizen = await actor("CITIZEN");
  const outsideCitizen = await actor("CITIZEN");
  const directlyLinkedCitizen = await actor("CITIZEN", otherMunicipalityId);
  await prisma.citizenAddress.createMany({
    data: [
      { userId: cityCitizen.user.id, state: "GO" },
      { userId: outsideCitizen.user.id, state: "TO" },
      { userId: directlyLinkedCitizen.user.id, state: "GO" },
    ].map((address) => ({
      ...address, city: `Municipio ${prefix}`, street: "Rua de teste", district: "Centro", noNumber: true,
    })),
  });

  async function listed(folder: string, role: UserRole, token = admin.token, limit = 100) {
    return api(`/users?municipalityFolder=${folder}&role=${role}&limit=${limit}&search=${prefix}`, "GET", undefined, token);
  }
  const localCitizens = await listed(municipalityId, "CITIZEN", admin.token, 1);
  assert.equal(localCitizens.status, 200);
  assert.equal(localCitizens.body.meta.municipalityFolder, municipalityId);
  assert.equal(localCitizens.body.meta.total, 1);
  assert.deepEqual(localCitizens.body.data.map((user: { id: string }) => user.id), [cityCitizen.user.id]);
  const otherCitizens = await listed(otherMunicipalityId, "CITIZEN");
  assert.deepEqual(otherCitizens.body.data.map((user: { id: string }) => user.id), [directlyLinkedCitizen.user.id]);
  const unassigned = await listed("unassigned", "CITIZEN");
  assert.ok(unassigned.body.data.some((user: { id: string }) => user.id === outsideCitizen.user.id));
  assert.ok(!unassigned.body.data.some((user: { id: string }) => user.id === cityCitizen.user.id || user.id === directlyLinkedCitizen.user.id));
  assert.deepEqual((await listed("unassigned", "ADMIN")).body.data.map((user: { id: string }) => user.id), [admin.user.id]);
  const managersExecutors = await listed(otherMunicipalityId, "EXECUTOR", manager.token);
  assert.equal(managersExecutors.body.meta.municipalityFolder, undefined);
  assert.deepEqual(
    new Set(managersExecutors.body.data.map((user: { id: string }) => user.id)),
    new Set([madeExecutor.body.id, executor.user.id]),
  );
  assert.equal((await listed("unassigned", "ADMIN", manager.token)).body.meta.total, 0);

  const changeEmailPath = `/users/${executor.user.id}`;
  const newEmail = `${prefix}.alterado@test.local`;
  const changeEmail = { email: `  ${newEmail.toUpperCase()}  `, confirmEmailChange: true };
  assert.equal((await api(changeEmailPath, "PATCH", changeEmail, manager.token)).status, 403);
  assert.equal((await api(changeEmailPath, "PATCH", { email: newEmail }, admin.token)).status, 400);
  assert.equal((await api(changeEmailPath, "PATCH", { ...changeEmail, email: citizen.user.email }, admin.token)).status, 409);
  const executorRefresh = await createRefreshToken(executor.user.id);
  const staleRecovery = await prisma.passwordRecovery.create({ data: {
    userId: executor.user.id, codeHash: "fixture-old-email",
    codeExpiresAt: new Date(Date.now() + 60_000), resendAvailableAt: new Date(),
  } });
  const changedEmail = await api(changeEmailPath, "PATCH", changeEmail, admin.token);
  assert.equal(changedEmail.status, 200, JSON.stringify(changedEmail.body));
  assert.equal(changedEmail.body.email, newEmail);
  assert.equal((await api("/me", "GET", undefined, executor.token)).status, 401);
  assert.equal((await api("/auth/mobile/refresh", "POST", { refreshToken: executorRefresh })).status, 401);
  assert.equal(await prisma.passwordRecovery.findUnique({ where: { id: staleRecovery.id } }), null);
  assert.equal((await api("/auth/login", "POST", { email: executor.user.email, password })).status, 401);
  assert.equal((await api("/auth/login", "POST", { email: newEmail, password })).status, 200);

  const reset = (id: string, token = admin.token) => api(`/users/${id}/temporary-password`, "POST", undefined, token);
  assert.equal((await reset(secretary.user.id, manager.token)).status, 403);
  assert.equal((await reset(citizen.user.id)).status, 404);

  const priorRefresh = await createRefreshToken(secretary.user.id);
  const issued = await reset(secretary.user.id);
  assert.equal(issued.status, 201);
  assert.ok(issued.body.temporaryPassword.length >= 24);
  assert.equal((await api("/me", "GET", undefined, secretary.token)).status, 401);
  assert.equal((await api("/auth/mobile/refresh", "POST", { refreshToken: priorRefresh })).status, 401);
  const signIn = (value: string, mobile = false) => api(mobile ? "/auth/mobile/login" : "/auth/login", "POST", { email: secretary.user.email, password: value });
  assert.equal((await signIn(password)).status, 401);
  const signInResult = await signIn(issued.body.temporaryPassword);
  assert.equal(signInResult.status, 200);
  assert.equal(signInResult.body.passwordChangeRequired, true);
  assert.equal(signInResult.body.token, undefined);
  assert.equal(signInResult.cookies, null);
  assert.equal((await api("/me", "GET", undefined, signInResult.body.ticket)).status, 401);
  assert.equal((await signIn(issued.body.temporaryPassword, true)).status, 403);

  const replacement = await reset(secretary.user.id);
  assert.equal(replacement.status, 201);
  const change = (ticket: string) => api("/auth/temporary-password/change", "POST", { ticket, newPassword, confirmPassword: newPassword });
  assert.equal((await change(signInResult.body.ticket)).status, 401);
  const current = await signIn(replacement.body.temporaryPassword);
  assert.equal((await change(current.body.ticket)).status, 200);
  assert.equal((await change(current.body.ticket)).status, 401);
  assert.equal((await signIn(replacement.body.temporaryPassword)).status, 401);
  const normal = await signIn(newPassword);
  assert.equal(normal.status, 200);
  assert.ok(normal.body.token);
  assert.equal((await api("/me", "GET", undefined, normal.body.token)).status, 200);

  const executorTemp = await reset(executor.user.id);
  assert.equal(executorTemp.status, 201);
  await prisma.user.update({ where: { id: executor.user.id }, data: { temporaryPasswordExpiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await api("/auth/login", "POST", { email: executor.user.email, password: executorTemp.body.temporaryPassword })).status, 401);
});
