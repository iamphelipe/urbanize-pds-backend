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
import { hashPassword } from "../src/utils/hash";

const prefix = "required-cpf.";
const password = "OptionalCpfSecure!2026";
const city = `CPF Required ${randomUUID()}`;
let server: Server;
let baseUrl: string;
let municipalityId: string;

function registration(email: string, extra: Record<string, unknown> = {}) {
  return { name: "Cidadão Teste", email, password, birthDate: "1990-01-01", ...extra };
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

describe("CPF obrigatório no cadastro do cidadão", { concurrency: false }, () => {
  it("rejeita cadastro por e-mail sem CPF e preserva o acesso de contas antigas", async () => {
    for (const [index, extra] of [{}, { cpf: "" }, { cpf: null }, { cpf: "   " }].entries()) {
      const email = prefix + "email-" + index + "@test.local";
      const result = await request("/auth/register", registration(email, extra));
      assert.equal(result.status, 400);
      assert.ok(result.body.errors.some((issue: { field: string }) => issue.field === "cpf"));
      assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email } }), 0);
    }

    const email = prefix + "legacy-active@test.local";
    await prisma.user.create({
      data: {
        name: "Cidadão antigo", email, password: await hashPassword(password),
        birthDate: new Date("1990-01-01"), role: UserRole.CITIZEN, emailVerifiedAt: new Date(),
      },
    });
    const login = await request("/auth/mobile/login", { email, password });
    assert.equal(login.status, 200);
    const firstSession = login.body;
    const profile = await request("/me", undefined, firstSession.token);
    assert.equal(profile.status, 200);
    assert.equal(profile.body.user.cpf, null);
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
    assert.equal((await request("/auth/register", registration(email, { cpf }))).status, 409);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email } })).cpf, cpf);
  });

  it("não efetiva cadastro pendente sem CPF válido e permite refazer com a mesma senha", async () => {
    const email = prefix + "legacy-pending@test.local";
    const code = "123456";
    const cpf = cpfFixture("933000003");
    const body = registration(email, { cpf });
    assert.equal((await request("/auth/register", body)).status, 201);

    for (const previousCpf of [null, "11111111111"]) {
      await prisma.pendingCitizenRegistration.update({
        where: { email },
        data: { cpf: previousCpf, codeHash: hashEmailVerificationCode(email, code), resendAvailableAt: new Date(0) },
      });

      const result = await request("/auth/mobile/verify-email", { email, code });
      assert.equal(result.status, 400);
      assert.match(result.body.message, /CPF ausente ou inválido/);
      assert.equal(await prisma.user.count({ where: { email } }), 0);
    }

    assert.equal((await request("/auth/register", { ...body, password: "DifferentSecurePassword!2026" })).status, 409);
    assert.equal((await request("/auth/register", body)).status, 201);
    await verify(email);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email } })).cpf, cpf);
  });

  for (const provider of [AuthProvider.GOOGLE, AuthProvider.APPLE]) {
    it(`${provider}: exige CPF e preserva outros cadastros pendentes`, async () => {
      const email = `${prefix}${provider.toLowerCase()}@test.local`;
      const unrelatedEmail = `${prefix}unrelated-${provider.toLowerCase()}@test.local`;
      const isGoogle = provider === AuthProvider.GOOGLE;
      const cpf = cpfFixture(isGoogle ? "933000004" : "933000005");
      const unrelatedCpf = cpfFixture(isGoogle ? "933000006" : "933000007");
      assert.equal((await request("/auth/register", registration(email, { cpf }))).status, 201);
      assert.equal((await request("/auth/register", registration(unrelatedEmail, { cpf: unrelatedCpf }))).status, 201);
      const identity = { subject: randomUUID(), email, name: "Cidadão Social" };
      const flow = await startSocialAuthentication("test-token", async () => identity, provider);
      assert.equal(flow.nextStep, "COMPLETE_REGISTRATION");
      if (flow.nextStep !== "COMPLETE_REGISTRATION") throw new Error("Expected registration flow");
      const path = `/auth/mobile/${provider.toLowerCase()}/complete-registration`;
      const body = { continuationToken: flow.continuationToken, name: identity.name, birthDate: "1990-01-01" };
      for (const invalidCpf of [undefined, null, "", "52998224726"]) {
        const invalid = await request(path, { ...body, cpf: invalidCpf });
        assert.equal(invalid.status, 400);
        assert.ok(invalid.body.errors.some((issue: { field: string }) => issue.field === "cpf"));
      }
      assert.equal(await prisma.user.count({ where: { email } }), 0);
      const result = await request(path, { ...body, cpf });
      assert.equal(result.status, 201);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      assert.equal(user.cpf, cpf);
      assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email } }), 0);
      assert.equal(await prisma.pendingCitizenRegistration.count({ where: { email: unrelatedEmail } }), 1);
      const login = await startSocialAuthentication("test-token", async () => identity, provider);
      assert.equal(login.nextStep, "AUTHENTICATED");
      if (login.nextStep !== "AUTHENTICATED") throw new Error("Expected authenticated flow");
      assert.equal(login.user.id, user.id);
      assert.equal((await request("/me", undefined, login.token)).body.user.cpf, cpf);
    });
  }

  it("documenta CPF obrigatório nos três caminhos de cadastro", () => {
    const document = swaggerSpec as any;
    for (const path of ["/auth/register", "/auth/mobile/google/complete-registration", "/auth/mobile/apple/complete-registration"]) {
      const schema = document.paths[path].post.requestBody.content["application/json"].schema;
      assert.equal(schema.required.includes("cpf"), true);
      assert.match(schema.properties.cpf.description, /Obrigatório/);
    }
  });
});
