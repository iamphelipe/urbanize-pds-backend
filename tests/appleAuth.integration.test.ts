import { cpfFixture } from "./cpfFixture";
import "./appleTestConfig";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import { AuthProvider, UserAccountStatus, UserRole, CitizenAccountDeletionStatus } from "@prisma/client";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { appleChallengeHash, encryptAppleRefreshToken, decryptAppleRefreshToken, verifyAppleIdentityToken } from "../src/services/appleIdentityService";
import { completeSocialRegistration, startSocialAuthentication } from "../src/services/socialAuthService";
import { deleteDueCitizenAccounts } from "../src/services/citizenAccountDeletionService";
import { processAppleTokenRevocations } from "../src/services/appleTokenRevocationService";
import { hashSocialAuthContinuationToken, hashSocialAuthLinkCode } from "../src/utils/socialAuthSecurity";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appleKey = { ...keys.publicKey.export({ format: "jwk" }), kid: "apple-test-key", alg: "RS256", use: "sig" };
const nativeFetch = global.fetch;
const codes = new Map<string, { idToken: string; refreshToken: string }>();
let server: Server;
let baseUrl: string;
let seq = 0;
let exchangeCount = 0;
const emailPrefix = "apple-auth-test.";
const newCpf = () => cpfFixture(`911${String(++seq).padStart(6, "0")}`);

function signedToken(nonce: string, subject: string, email: string, claims: Record<string, unknown> = {}, options: jwt.SignOptions = {}) {
  return jwt.sign({ nonce, email, email_verified: "true", ...claims }, keys.privateKey, {
    algorithm: "RS256", keyid: appleKey.kid, issuer: "https://appleid.apple.com", audience: env.APPLE_AUTH_CLIENT_ID, subject, expiresIn: "5m", ...options,
  });
}
async function post(path: string, body: unknown = {}) {
  const response = await nativeFetch(`${baseUrl}/api/auth/mobile/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as any, headers: response.headers };
}
async function applePayload(subject = randomUUID(), email = `${emailPrefix}${randomUUID()}@privaterelay.appleid.com`) {
  const challenge = await post("apple/challenge");
  assert.equal(challenge.status, 200);
  const authorizationCode = randomUUID();
  const idToken = signedToken(challenge.body.nonce, subject, email);
  codes.set(authorizationCode, { idToken, refreshToken: `apple-refresh-${subject}` });
  return { subject, email, payload: { idToken, authorizationCode, challengeToken: challenge.body.challengeToken, name: "Cidadão Apple" } };
}

before(async () => {
  await prisma.$connect();
  global.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input);
    if (url === "https://appleid.apple.com/auth/keys") return new Response(JSON.stringify({ keys: [appleKey] }), { status: 200 });
    if (url === "https://appleid.apple.com/auth/token") {
      exchangeCount += 1;
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("client_id"), env.APPLE_AUTH_CLIENT_ID);
      const secret = jwt.decode(body.get("client_secret")!) as jwt.JwtPayload;
      assert.equal(secret.iss, env.APPLE_TEAM_ID);
      assert.equal(secret.sub, env.APPLE_AUTH_CLIENT_ID);
      const token = codes.get(body.get("code")!);
      codes.delete(body.get("code")!);
      if (!token) return new Response("{}", { status: 400 });
      return new Response(JSON.stringify({ id_token: token.idToken, refresh_token: token.refreshToken }), { status: 200 });
    }
    if (url === "https://appleid.apple.com/auth/revoke") return new Response("", { status: 200 });
    return nativeFetch(input, init);
  }) as typeof fetch;
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  global.fetch = nativeFetch;
  await prisma.user.deleteMany({ where: { email: { startsWith: emailPrefix } } });
  await prisma.pendingSocialAuthentication.deleteMany({ where: { providerEmail: { startsWith: emailPrefix } } });
  await prisma.appleAuthenticationChallenge.deleteMany();
  await prisma.appleTokenRevocationTask.deleteMany();
  await prisma.$disconnect();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe("login Apple do cidadão", { concurrency: false }, () => {
  it("cria desafio de uso único sem cache e rejeita replay antes de trocar o código", async () => {
    const fixture = await applePayload();
    const result = await post("apple", fixture.payload);
    assert.equal(result.status, 202);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const before = exchangeCount;
    const replay = await post("apple", fixture.payload);
    assert.equal(replay.status, 401);
    assert.equal(exchangeCount, before);
    assert.equal(await prisma.appleAuthenticationChallenge.count({ where: { tokenHash: appleChallengeHash(fixture.payload.challengeToken) } }), 0);
  });

  it("aceita email oculto, conclui cadastro, cria sessão e não expõe o token Apple", async () => {
    const fixture = await applePayload();
    const pending = await post("apple", fixture.payload);
    assert.equal(pending.status, 202);
    assert.equal(pending.body.profile.email, fixture.email);
    assert.equal(pending.body.profile.name, "Cidadão Apple");
    assert.equal(JSON.stringify(pending.body).includes("apple-refresh"), false);
    const wrongProvider = await post("google/complete-registration", { continuationToken: pending.body.continuationToken, name: "Cidadão Apple", cpf: newCpf(), birthDate: "1990-01-01" });
    assert.equal(wrongProvider.status, 400);
    const result = await post("apple/complete-registration", { continuationToken: pending.body.continuationToken, name: "Cidadão Apple", cpf: newCpf(), birthDate: "1990-01-01" });
    assert.equal(result.status, 201);
    assert.equal(result.body.nextStep, "ADDRESS_SETUP");
    assert.equal(result.body.user.email, fixture.email);
    assert.ok(result.body.refreshToken);
    const identity = await prisma.userAuthIdentity.findUniqueOrThrow({ where: { provider_providerSubject: { provider: AuthProvider.APPLE, providerSubject: fixture.subject } } });
    assert.equal(decryptAppleRefreshToken(identity.providerRefreshTokenEncrypted!), `apple-refresh-${fixture.subject}`);
    assert.equal(identity.providerRefreshTokenEncrypted!.includes("apple-refresh"), false);
    const repeat = await applePayload(fixture.subject, fixture.email);
    delete (repeat.payload as { name?: string }).name;
    const login = await post("apple", repeat.payload);
    assert.equal(login.status, 200);
    assert.equal(login.body.user.id, result.body.user.id);
    assert.equal(login.body.user.name, "Cidadão Apple");
  });

  it("rejeita assinatura, audience, issuer, nonce, validade e email não verificado inválidos", async () => {
    const nonce = "n".repeat(64);
    const subject = randomUUID();
    const email = `${emailPrefix}security@test.local`;
    const options: [Record<string, unknown>, jwt.SignOptions][] = [
      [{}, { audience: "other.app" }], [{}, { issuer: "https://example.com" }],
      [{ nonce: "different" }, {}], [{ email_verified: "false" }, {}],
      [{}, { expiresIn: -30 }], [{ iat: Math.floor(Date.now() / 1000) + 60 }, {}],
    ];
    for (const [claims, opts] of options) await assert.rejects(verifyAppleIdentityToken(signedToken(nonce, subject, email, claims, opts), nonce), /autenticar/);
    const badSignature = jwt.sign({ nonce, email, email_verified: true }, "wrong-secret", { algorithm: "HS256", keyid: appleKey.kid });
    await assert.rejects(verifyAppleIdentityToken(badSignature, nonce), /autenticar/);
    await assert.rejects(verifyAppleIdentityToken(signedToken(nonce, subject, email, {}, { keyid: "unknown-key" }), nonce), /autenticar/);
  });

  it("rejeita desafio expirado e código que pertence a outra identidade Apple", async () => {
    const expired = await applePayload();
    await prisma.appleAuthenticationChallenge.update({ where: { tokenHash: appleChallengeHash(expired.payload.challengeToken) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await post("apple", expired.payload)).status, 401);
    const fixture = await applePayload();
    const other = signedToken(appleChallengeHash(fixture.payload.challengeToken), "other-subject", fixture.email);
    codes.set(fixture.payload.authorizationCode, { idToken: other, refreshToken: "should-not-be-stored" });
    assert.equal((await post("apple", fixture.payload)).status, 401);
    assert.equal(await prisma.pendingSocialAuthentication.count({ where: { providerSubject: fixture.subject } }), 0);
  });

  it("confirma por código antes de vincular uma conta local e isola os provedores", async () => {
    const email = `${emailPrefix}${randomUUID()}@test.local`;
    const user = await prisma.user.create({ data: { name: "Cidadão Existente", email, cpf: newCpf(), birthDate: new Date("1990-01-01"), role: UserRole.CITIZEN, emailVerifiedAt: new Date() } });
    const fixture = await applePayload(randomUUID(), email);
    const result = await post("apple", fixture.payload);
    assert.equal(result.status, 202);
    assert.equal(result.body.nextStep, "VERIFY_ACCOUNT_LINK");
    assert.equal(await prisma.userAuthIdentity.count({ where: { userId: user.id } }), 0);
    const pending = await prisma.pendingSocialAuthentication.findUniqueOrThrow({ where: { continuationTokenHash: hashSocialAuthContinuationToken(result.body.continuationToken) } });
    const code = "123456";
    await prisma.pendingSocialAuthentication.update({ where: { id: pending.id }, data: { verificationCodeHash: hashSocialAuthLinkCode(AuthProvider.APPLE, fixture.subject, email, code), resendAvailableAt: new Date(Date.now() - 1000) } });
    assert.equal((await post("google/verify-link", { continuationToken: result.body.continuationToken, code })).status, 400);
    const linked = await post("apple/verify-link", { continuationToken: result.body.continuationToken, code });
    assert.equal(linked.status, 200);
    assert.equal(linked.body.user.id, user.id);
    assert.equal((await post("apple/verify-link", { continuationToken: result.body.continuationToken, code })).status, 400);
  });

  it("bloqueia usuários inativos, administrativos e com exclusão agendada", async () => {
    for (const data of [{ isActive: false }, { role: UserRole.MANAGER }, { accountStatus: UserAccountStatus.DELETION_PENDING }]) {
      const subject = randomUUID();
      const email = `${emailPrefix}${subject}@test.local`;
      const user = await prisma.user.create({ data: { name: "Cidadão bloqueado", email, cpf: newCpf(), birthDate: new Date("1990-01-01"), role: UserRole.CITIZEN, emailVerifiedAt: new Date(), ...data } });
      await prisma.userAuthIdentity.create({ data: { userId: user.id, provider: AuthProvider.APPLE, providerSubject: subject, providerEmail: email } });
      await assert.rejects(startSocialAuthentication("unused", async () => ({ subject, email }), AuthProvider.APPLE));
    }
  });

  it("não funde contas automaticamente por CPF quando o email Apple é privado", async () => {
    const cpf = newCpf();
    await prisma.user.create({ data: { name: "Cidadão Local", email: `${emailPrefix}${randomUUID()}@test.local`, cpf, birthDate: new Date("1990-01-01"), role: UserRole.CITIZEN } });
    const fixture = await applePayload();
    const result = await post("apple", fixture.payload);
    await assert.rejects(completeSocialRegistration({ continuationToken: result.body.continuationToken, name: "Cidadão Apple", cpf, birthDate: "1990-01-01" }, AuthProvider.APPLE));
    assert.equal(await prisma.userAuthIdentity.count({ where: { providerSubject: fixture.subject } }), 0);
  });

  it("criptografa tokens com autenticação e detecta adulteração", () => {
    const encrypted = encryptAppleRefreshToken("private-refresh-token");
    assert.equal(decryptAppleRefreshToken(encrypted), "private-refresh-token");
    const truncatedTag = encrypted.split(".");
    truncatedTag[2] = Buffer.from(truncatedTag[2]!, "base64url").subarray(0, 8).toString("base64url");
    assert.throws(() => decryptAppleRefreshToken(truncatedTag.join(".")));
    const parts = encrypted.split(".");
    const bytes = Buffer.from(parts[3]!, "base64url"); bytes[0] = bytes[0]! ^ 1;
    parts[3] = bytes.toString("base64url");
    assert.throws(() => decryptAppleRefreshToken(parts.join(".")));
  });

  it("exclui o cidadão e mantém revogação persistida com tentativa posterior após falha", async () => {
    const subject = randomUUID();
    const email = `${emailPrefix}${subject}@test.local`;
    const tokenEncrypted = encryptAppleRefreshToken(`refresh-for-deletion-${subject}`);
    const user = await prisma.user.create({ data: { name: "Cidadão Excluir", email, cpf: newCpf(), role: UserRole.CITIZEN, accountStatus: UserAccountStatus.DELETION_PENDING } });
    await prisma.userAuthIdentity.create({ data: { userId: user.id, provider: AuthProvider.APPLE, providerSubject: subject, providerRefreshTokenEncrypted: tokenEncrypted } });
    await prisma.citizenAccountDeletion.create({ data: { userId: user.id, status: CitizenAccountDeletionStatus.SCHEDULED, scheduledFor: new Date(Date.now() - 1000), codeHash: "test-code", codeExpiresAt: new Date(Date.now() + 1000), reactivationTokenHash: "test-token" } });
    assert.equal((await deleteDueCitizenAccounts()).deletedCount, 1);
    assert.equal(await prisma.user.count({ where: { id: user.id } }), 0);
    const task = await prisma.appleTokenRevocationTask.findUniqueOrThrow({ where: { tokenEncrypted } });
    await processAppleTokenRevocations(async () => { throw new Error("temporary failure"); });
    assert.equal((await prisma.appleTokenRevocationTask.findUniqueOrThrow({ where: { id: task.id } })).attempts, 1);
    await prisma.appleTokenRevocationTask.update({ where: { id: task.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await processAppleTokenRevocations(async value => { assert.equal(decryptAppleRefreshToken(value), `refresh-for-deletion-${subject}`); });
    assert.equal(await prisma.appleTokenRevocationTask.count({ where: { id: task.id } }), 0);
  });
});
