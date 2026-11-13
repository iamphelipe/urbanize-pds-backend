import { cpfFixture } from "./cpfFixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { AuthProvider, UserRole } from "@prisma/client";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { swaggerSpec } from "../src/config/swagger";
import { startSocialAuthentication } from "../src/services/socialAuthService";
import { createServiceRequest } from "../src/services/serviceRequestService";
import { hashEmailVerificationCode } from "../src/utils/emailVerificationCode";

const prefix = "optional-cpf.";
const password = "OptionalCpfSecure!2026";
const city = `CPF Optional ${randomUUID()}`;
let server: Server;
let baseUrl: string;
let municipalityId: string;

function registration(email: string, extra: Record<string, unknown> = {}) {
  return { name: "Cidadão Sem CPF", email, password, birthDate: "1990-01-01", ...extra };
}
async function request(path: string, body?: unknown, token?: string) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}
async function verify(email: string) {
  const code = "123456";
  await prisma.pendingCitizenRegistration.update({ where: { email }, data: { codeHash: hashEmailVerificationCode(email, code) } });
  const result = await request("/auth/mobile/verify-email", { email, code });
  assert.equal(result.status, 200);
  return result.body;
}

before(async () => {
  await prisma.$connect();
  const municipality = await prisma.municipality.create({ data: { name: city, state: "TO" } });
  municipalityId = municipality.id;
  await prisma.user.create({ data: { name: "Gestor Teste", email: `${prefix}manager@test.local`, cpf: "93300000001", role: UserRole.MANAGER, municipalityId } });
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  try {
    await prisma.serviceRequestHistory.deleteMany({ where: { serviceRequest: { municipalityId } } });
    await prisma.serviceRequestImage.deleteMany({ where: { serviceRequest: { municipalityId } } });
    await prisma.serviceRequest.deleteMany({ where: { municipalityId } });
    await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
    await prisma.pendingCitizenRegistration.deleteMany({ where: { email: { startsWith: prefix } } });
    await prisma.pendingSocialAuthentication.deleteMany({ where: { providerEmail: { startsWith: prefix } } });
    await prisma.municipality.delete({ where: { id: municipalityId } });
  } finally {
    await prisma.$disconnect();
  }
});

describe("CPF opcional do cidadão", { concurrency: false }, () => {
  it("cadastra vários cidadãos sem CPF, verifica email, faz login e permite solicitações", async () => {
    let firstSession: any;
    for (const [index, extra] of [{}, { cpf: "" }, { cpf: null }, { cpf: "   " }].entries()) {
      const email = `${prefix}email-${index}@test.local`;
      assert.equal((await request("/auth/register", registration(email, extra))).status, 201);
      const session = await verify(email);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { email } })).cpf, null);
      const login = await request("/auth/mobile/login", { email, password });
      assert.equal(login.status, 200);
      const profile = await request("/me", undefined, login.body.token);
      assert.equal(profile.status, 200);
      assert.equal(profile.body.user.cpf, null);
      firstSession ??= session;
    }
    const serviceRequest = await createServiceRequest({
      categoryId: "OTHER",
      citizenId: firstSession.user.id,
      description: "Iluminação pública precisa de manutenção",
      imageUrls: ["/uploads/optional-cpf-test.jpg"],
      latitude: -10.0, longitude: -48.0,
      street: "Rua Teste", district: "Centro", city, state: "TO",
    });
    assert.ok(serviceRequest);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: serviceRequest.id } })).citizenId, firstSession.user.id);
    assert.equal((await request("/service-requests/my", undefined, firstSession.token)).status, 200);
  });

  it("continua rejeitando CPF inválido e identidades duplicadas quando informado", async () => {
    for (const cpf of ["123", "123456789012", "abcdefghijk", 12345678901, "11111111111", "52998224726"]) {
      const email = `${prefix}invalid-${randomUUID()}@test.local`;
      const result = await request("/auth/register", registration(email, { cpf }));
      assert.equal(result.status, 400);
      assert.ok(result.body.errors.some((issue: { field: string }) => issue.field === "cpf"));
      assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email } }), 0);
    }
    const email = `${prefix}with-cpf@test.local`;
    const cpf = cpfFixture("933000002");
    assert.equal((await request("/auth/register", registration(email, { cpf }))).status, 201);
    assert.equal((await request("/auth/register", registration(`${prefix}pending-conflict@test.local`, { cpf }))).status, 429);
    assert.equal(await prisma.pendingCitizenRegistration.count({ where: { cpf } }), 1);
    await verify(email);
    assert.equal((await request("/auth/register", registration(`${prefix}user-conflict@test.local`, { cpf }))).status, 409);
    assert.equal((await request("/auth/register", registration(email))).status, 409);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email } })).cpf, cpf);
  });

  it("não efetiva cadastro pendente com CPF inválido anterior à validação", async () => {
    const email = `${prefix}legacy-pending@test.local`;
    const code = "123456";
    assert.equal((await request("/auth/register", registration(email))).status, 201);
    await prisma.pendingCitizenRegistration.update({
      where: { email },
      data: { cpf: "11111111111", codeHash: hashEmailVerificationCode(email, code) },
    });

    const result = await request("/auth/mobile/verify-email", { email, code });
    assert.equal(result.status, 400);
    assert.match(result.body.message, /CPF inválido/);
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });

  it("permite repetir cadastro pendente sem CPF preservando senha e cooldown", async () => {
    const email = `${prefix}retry@test.local`;
    const body = registration(email);
    assert.equal((await request("/auth/register", body)).status, 201);
    assert.equal((await request("/auth/register", body)).status, 429);
    await prisma.pendingCitizenRegistration.update({ where: { email }, data: { resendAvailableAt: new Date(Date.now() - 1000) } });
    assert.equal((await request("/auth/register", { ...body, password: "DifferentSecurePassword!2026" })).status, 409);
    assert.equal((await request("/auth/register", body)).status, 201);
    assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email } }), 1);
  });

  for (const provider of [AuthProvider.GOOGLE, AuthProvider.APPLE]) {
    it(`${provider}: conclui cadastro sem CPF e preserva outros cadastros pendentes`, async () => {
      const email = `${prefix}${provider.toLowerCase()}@test.local`;
      const unrelatedEmail = `${prefix}unrelated-${provider.toLowerCase()}@test.local`;
      assert.equal((await request("/auth/register", registration(email))).status, 201);
      assert.equal((await request("/auth/register", registration(unrelatedEmail))).status, 201);
      const identity = { subject: randomUUID(), email, name: "Cidadão Social" };
      const flow = await startSocialAuthentication("test-token", async () => identity, provider);
      assert.equal(flow.nextStep, "COMPLETE_REGISTRATION");
      if (flow.nextStep !== "COMPLETE_REGISTRATION") throw new Error("Expected registration flow");
      const path = `/auth/mobile/${provider.toLowerCase()}/complete-registration`;
      const invalid = await request(path, { continuationToken: flow.continuationToken, name: identity.name, birthDate: "1990-01-01", cpf: "52998224726" });
      assert.equal(invalid.status, 400);
      assert.ok(invalid.body.errors.some((issue: { field: string }) => issue.field === "cpf"));
      assert.equal(await prisma.user.count({ where: { email } }), 0);
      const result = await request(path, { continuationToken: flow.continuationToken, name: identity.name, birthDate: "1990-01-01" });
      assert.equal(result.status, 201);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      assert.equal(user.cpf, null);
      assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email } }), 0);
      assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email: unrelatedEmail } }), 1);
      const login = await startSocialAuthentication("test-token", async () => identity, provider);
      assert.equal(login.nextStep, "AUTHENTICATED");
      if (login.nextStep !== "AUTHENTICATED") throw new Error("Expected authenticated flow");
      assert.equal(login.user.id, user.id);
      assert.equal((await request("/me", undefined, login.token)).body.user.cpf, null);
    });
  }

  it("documenta CPF opcional nos três caminhos de cadastro", () => {
    const document = swaggerSpec as any;
    for (const path of ["/auth/register", "/auth/mobile/google/complete-registration", "/auth/mobile/apple/complete-registration"]) {
      const schema = document.paths[path].post.requestBody.content["application/json"].schema;
      assert.equal(schema.required.includes("cpf"), false);
      assert.match(schema.properties.cpf.description, /Opcional/);
    }
  });
});
