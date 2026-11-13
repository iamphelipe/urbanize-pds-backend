import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import jwt from "jsonwebtoken";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { birthDateMinimum, birthDateSchema, birthDateToday } from "../src/validators/birthDateValidator";
import { registerSchema, completeGoogleRegistrationSchema } from "../src/validators/authValidator";
import { createManagerSchema, createExecutorSchema, createDepartmentManagerSchema } from "../src/validators/managerValidator";
import { updateMyProfileSchema } from "../src/validators/profileValidator";

const prefix = `weekly-retest-${randomUUID()}`;
const municipalityIds: string[] = [];
const userIds: string[] = [];
let server: Server;
let baseUrl: string;
let adminToken: string;
let municipalityId: string;
let managerToken: string;
let managerId: string;
let targetId: string;
let serviceRequestId: string;

function token(id: string, role: string) {
  return jwt.sign({ id, role, sessionVersion: 0 }, env.JWT_SECRET, {
    algorithm: "HS256", subject: id, issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE, expiresIn: "1h",
  });
}

async function api(path: string, body?: unknown, method = "GET", auth = adminToken) {
  const response = await fetch(baseUrl + "/api" + path, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  const municipality = await prisma.municipality.create({ data: { name: "Goiânia", state: "GO" } });
  municipalityId = municipality.id;
  municipalityIds.push(municipality.id);
  const admin = await prisma.user.create({ data: { name: "Administrador Reteste", email: prefix + ".admin@test.local", role: "ADMIN" } });
  adminToken = token(admin.id, admin.role);
  const manager = await prisma.user.create({ data: {
    name: "Gestor que alterou a prioridade", email: prefix + ".manager@test.local",
    role: "MANAGER", municipalityId,
  } });
  managerId = manager.id;
  managerToken = token(manager.id, manager.role);
  const target = await prisma.user.create({ data: {
    name: "Usuário inativo de teste", email: prefix + ".target@test.local", isActive: false,
    birthDate: new Date("1990-05-10T00:00:00.000Z"),
  } });
  targetId = target.id;
  userIds.push(admin.id, manager.id, target.id);
  const request = await prisma.serviceRequest.create({ data: {
    municipalityId, description: "Solicitação para reteste de prioridade", street: "Rua 38",
    district: "Marista", city: "Goiânia", state: "GO", latitude: -16, longitude: -49,
    status: "FORWARDED_TO_DEPARTMENT", priority: "NORMAL",
  } });
  serviceRequestId = request.id;
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  try {
    await prisma.serviceRequestHistory.deleteMany({ where: { serviceRequestId } });
    await prisma.notification.deleteMany({ where: { municipalityId } });
    await prisma.serviceRequest.deleteMany({ where: { id: serviceRequestId } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.municipality.deleteMany({ where: { id: { in: municipalityIds } } });
  } finally { await prisma.$disconnect(); }
});

test("DF01: criação e edição rejeitam Goiânia/Goiania na mesma UF e mantêm o registro original", async () => {
  const other = await prisma.municipality.create({ data: { name: "Teste DF01", state: "GO", status: "INACTIVE" } });
  municipalityIds.push(other.id);
  for (const name of ["Goiânia", "Goiania", " GOIANIA ", "Goia\u0302nia"]) {
    const update = await api("/municipalities/" + other.id, { name, state: "GO" }, "PUT");
    assert.equal(update.status, 409, JSON.stringify(update.body));
    const create = await api("/municipalities", { name, state: "GO" }, "POST");
    assert.equal(create.status, 409, JSON.stringify(create.body));
  }
  const original = await prisma.municipality.findUniqueOrThrow({ where: { id: other.id } });
  assert.equal(original.name, "Teste DF01");
  assert.equal(original.status, "INACTIVE");
  const own = await api("/municipalities/" + municipalityId, { name: "  GOIÂNIA  " }, "PUT");
  assert.equal(own.status, 200);
  const anotherState = await api("/municipalities", { name: "Goiania", state: "SP" }, "POST");
  assert.equal(anotherState.status, 201, JSON.stringify(anotherState.body));
  municipalityIds.push(anotherState.body.id);
});

test("DF01: normaliza espaços e impede duas criações concorrentes de variantes do mesmo nome", async () => {
  const name = `São José ${prefix}`;
  const results = await Promise.all([
    api("/municipalities", { name, state: "TO" }, "POST"),
    api("/municipalities", { name: `sao   jose ${prefix}`, state: "TO" }, "POST"),
  ]);
  const created = results.filter((r) => r.status === 201);
  municipalityIds.push(...created.map((r) => r.body.id));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const available = await api("/municipalities/availability?" + new URLSearchParams({ city: `sao   jose ${prefix}`, state: "TO" }));
  assert.equal(available.body.municipality.id, created[0].body.id);
});

test("DF01: duas edições simultâneas não criam municípios equivalentes", async () => {
  const initial = await prisma.municipality.createManyAndReturn({ data: [
    { name: prefix + " A", state: "TO" }, { name: prefix + " B", state: "TO" },
  ] });
  municipalityIds.push(...initial.map((r) => r.id));
  const results = await Promise.all(initial.map((r, i) =>
    api("/municipalities/" + r.id, { name: (i ? "Acailandia " : "Açailândia ") + prefix }, "PUT"),
  ));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

test("DF02: a API devolve nome, perfil e data do responsável por cada mudança de prioridade", async () => {
  for (const priority of ["HIGH", "NORMAL"]) {
    const changed = await api("/service-requests/" + serviceRequestId + "/priority", { priority }, "PATCH", managerToken);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
  }
  const history = await api("/service-requests/" + serviceRequestId + "/history");
  assert.equal(history.status, 200);
  const entries = history.body.filter((entry: { note?: string }) => entry.note?.startsWith("Prioridade alterada"));
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.equal(entry.changedBy.id, managerId);
    assert.equal(entry.changedBy.name, "Gestor que alterou a prioridade");
    assert.equal(entry.changedBy.role, "MANAGER");
    assert.ok(Number.isFinite(Date.parse(entry.createdAt)));
  }
});

test("DF03: editar usuário com nascimento futuro ou data impossível retorna 400 sem persistir", async () => {
  for (const birthDate of ["2030-05-10", "9999-12-31", "2025-02-29", "2000-02-30", "0001-01-01", "1800-01-01"]) {
    const result = await api("/users/" + targetId, { birthDate }, "PATCH");
    assert.equal(result.status, 400, JSON.stringify(result.body));
    assert.ok(result.body.errors.some((issue: { field: string }) => issue.field === "birthDate"));
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: targetId } })).birthDate?.toISOString(), "1990-05-10T00:00:00.000Z");
  }
  const valid = await api("/users/" + targetId, { birthDate: "2000-02-29" }, "PATCH");
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  const listed = await api("/users?search=" + encodeURIComponent(prefix + ".target"));
  assert.equal(listed.body.data[0].birthDate, "2000-02-29T00:00:00.000Z");
});

test("DF03: o próprio perfil também rejeita datas futuras e usa o dia civil brasileiro", async () => {
  const result = await api("/me", { birthDate: "2030-05-10" }, "PATCH", managerToken);
  assert.equal(result.status, 400);
  assert.equal(birthDateToday(new Date("2026-11-14T01:00:00Z")), "2026-11-13");
  assert.equal(birthDateSchema.safeParse(birthDateToday()).success, true);
  assert.equal(birthDateSchema.safeParse("2000-02-29").success, true);
});

test("Relatório 3 / DEF01: limite de 120 anos é inclusivo e respeita dia brasileiro e ano bissexto", () => {
  assert.equal(birthDateMinimum(new Date("2026-11-14T01:00:00Z")), "1906-11-13");
  assert.equal(birthDateMinimum(new Date("2020-02-29T12:00:00Z")), "1900-03-01");
  const minimum = birthDateMinimum();
  const previous = new Date(minimum + "T00:00:00.000Z");
  previous.setUTCDate(previous.getUTCDate() - 1);
  for (const schema of [
    birthDateSchema,
    createManagerSchema.shape.birthDate,
    createExecutorSchema.shape.birthDate,
    createDepartmentManagerSchema.shape.birthDate,
    registerSchema.shape.birthDate,
    completeGoogleRegistrationSchema.shape.birthDate,
  ]) {
    assert.equal(schema.safeParse(minimum).success, true);
    assert.equal(schema.safeParse(previous.toISOString().slice(0, 10)).success, false);
    assert.equal(schema.safeParse("0001-01-01").success, false);
  }
  assert.equal(updateMyProfileSchema.safeParse({ birthDate: null }).success, true);
  assert.equal(registerSchema.shape.birthDate.safeParse(birthDateToday()).success, false, "idade mínima do cidadão preservada");
});

test("Relatório 3 / DEF01: próprio perfil rejeita nascimento muito antigo sem gravar e aceita data válida", async () => {
  const before = await prisma.user.findUniqueOrThrow({ where: { id: managerId } });
  for (const birthDate of ["1800-01-01", "0001-01-01", "2025-02-29", "2030-05-10"]) {
    const result = await api("/me", { birthDate }, "PATCH", managerToken);
    assert.equal(result.status, 400, JSON.stringify(result.body));
    assert.ok(result.body.errors.some((issue: { field: string }) => issue.field === "birthDate"));
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: managerId } })).birthDate, before.birthDate);
  }
  const valid = await api("/me", { birthDate: "2000-02-29" }, "PATCH", managerToken);
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal((await api("/me", undefined, "GET", managerToken)).body.user.birthDate, "2000-02-29T00:00:00.000Z");
});

test("Relatório 3 / DEF03: administrador rejeita CPF inválido e cadastra gestor com dígitos válidos", async () => {
  let cpf = String(randomInt(100000000, 999999999));
  for (const length of [9, 10]) {
    const sum = [...cpf].reduce((total, digit, index) => total + Number(digit) * (length + 1 - index), 0);
    const digit = (sum * 10) % 11;
    cpf += digit === 10 ? "0" : String(digit);
  }
  const body = {
    name: "Gestor CPF de teste", email: prefix + ".cpf@test.local",
    password: "PdsRetesteNascimento!2026", cpf, municipalityId, birthDate: "1990-01-01",
  };
  const count = await prisma.user.count();
  for (const invalidCpf of ["12345678900", "11111111111", cpf.slice(0, -1) + (Number(cpf[cpf.length - 1]) + 1) % 10]) {
    const result = await api("/users/managers", { ...body, cpf: invalidCpf }, "POST");
    assert.equal(result.status, 400, JSON.stringify(result.body));
    assert.ok(result.body.errors.some((issue: { field: string }) => issue.field === "cpf"));
    assert.equal(await prisma.user.count(), count);
  }
  const oldDate = await api("/users/managers", { ...body, birthDate: "1800-01-01" }, "POST");
  assert.equal(oldDate.status, 400, JSON.stringify(oldDate.body));
  assert.equal(await prisma.user.count(), count);
  const valid = await api("/users/managers", body, "POST");
  const saved = await prisma.user.findUnique({ where: { email: body.email } });
  if (saved) userIds.push(saved.id);
  assert.equal(valid.status, 201, JSON.stringify(valid.body));
  assert.ok(saved);
  assert.equal(saved.cpf, cpf);
  assert.equal(saved.role, "MANAGER");
  assert.equal(saved.municipalityId, municipalityId);
});
