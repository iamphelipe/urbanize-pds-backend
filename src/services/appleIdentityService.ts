import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, type JsonWebKey } from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { z } from "zod";

import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import { normalizeUserEmail } from "../utils/userIdentity";

const APPLE_ISSUER = "https://appleid.apple.com";
type AppleKey = JsonWebKey & { kid: string; alg?: string; use?: string };
let cachedKeys: AppleKey[] = [];
let keysExpireAt = 0;
let lastKeysFetchAt = 0;
let keysRequest: Promise<void> | undefined;

export interface AppleAuthenticationData {
  idToken: string;
  authorizationCode: string;
  challengeToken: string;
  name?: string;
}

export function assertAppleAuthenticationConfigured() {
  if (!env.APPLE_AUTH_CLIENT_ID || !env.APPLE_TEAM_ID || !env.APPLE_KEY_ID || !env.APPLE_PRIVATE_KEY || !env.APPLE_TOKEN_ENCRYPTION_KEY) {
    throw new AppError(503, "Login com Apple indisponível. Tente novamente mais tarde.");
  }
}

export function appleChallengeHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function loadAppleKeys(force: boolean) {
  const now = Date.now();
  if (cachedKeys.length && now < keysExpireAt && (!force || now - lastKeysFetchAt < 60_000)) return;
  if (!keysRequest) {
    keysRequest = (async () => {
      const response = await fetch(`${APPLE_ISSUER}/auth/keys`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("Apple keys unavailable");
      const body = await response.json() as { keys?: AppleKey[] };
      if (!Array.isArray(body.keys) || !body.keys.length) throw new Error("Invalid Apple keys");
      cachedKeys = body.keys.filter(key => key.kty === "RSA" && typeof key.kid === "string" && key.use === "sig" && key.alg === "RS256");
      if (!cachedKeys.length) throw new Error("Invalid Apple keys");
      lastKeysFetchAt = Date.now();
      keysExpireAt = lastKeysFetchAt + 60 * 60 * 1000;
    })().finally(() => { keysRequest = undefined; });
  }
  await keysRequest;
}

export async function verifyAppleIdentityToken(idToken: string, expectedNonce: string) {
  try {
    const decoded = jwt.decode(idToken, { complete: true });
    if (!decoded || decoded.header.alg !== "RS256" || typeof decoded.header.kid !== "string") throw new Error("Invalid Apple header");
    await loadAppleKeys(false);
    let key = cachedKeys.find(value => value.kid === decoded.header.kid);
    if (!key) {
      await loadAppleKeys(true);
      key = cachedKeys.find(value => value.kid === decoded.header.kid);
    }
    if (!key) throw new Error("Unknown Apple key");
    const payload = jwt.verify(idToken, createPublicKey({ key, format: "jwk" }), {
      algorithms: ["RS256"], issuer: APPLE_ISSUER, audience: env.APPLE_AUTH_CLIENT_ID,
      maxAge: "10m", clockTolerance: 5,
    }) as JwtPayload;
    if (!payload.sub || payload.sub.length > 255 || !Number.isInteger(payload.exp) || !Number.isInteger(payload.iat) || payload.iat! > Math.floor(Date.now() / 1000) + 5 || payload.nonce !== expectedNonce || !(payload.email_verified === true || payload.email_verified === "true")) {
      throw new Error("Invalid Apple claims");
    }
    const email = z.string().email().max(180).transform(normalizeUserEmail).parse(payload.email);
    // The relay address is the user's address; do not ask for their real email.
    return { subject: payload.sub, email };
  } catch {
    throw new AppError(401, "Não foi possível autenticar com a Apple");
  }
}

function createAppleClientSecret() {
  assertAppleAuthenticationConfigured();
  return jwt.sign({}, env.APPLE_PRIVATE_KEY.replace(/\\n/g, "\n"), {
    algorithm: "ES256", keyid: env.APPLE_KEY_ID, issuer: env.APPLE_TEAM_ID,
    subject: env.APPLE_AUTH_CLIENT_ID, audience: APPLE_ISSUER, expiresIn: "5m",
  });
}

export function encryptAppleRefreshToken(token: string) {
  assertAppleAuthenticationConfigured();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(env.APPLE_TOKEN_ENCRYPTION_KEY, "hex"), iv, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptAppleRefreshToken(value: string) {
  assertAppleAuthenticationConfigured();
  const [version, iv, tag, ciphertext, extra] = value.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext || extra !== undefined) throw new Error("Invalid encrypted Apple token");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(env.APPLE_TOKEN_ENCRYPTION_KEY, "hex"), Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

export async function exchangeAppleAuthorizationCode(code: string, expectedSubject: string, expectedNonce: string) {
  try {
    const response = await fetch(`${APPLE_ISSUER}/auth/token`, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: env.APPLE_AUTH_CLIENT_ID, client_secret: createAppleClientSecret(), code, grant_type: "authorization_code" }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Apple exchange failed");
    const tokens = await response.json() as { id_token?: string; refresh_token?: string };
    if (!tokens.id_token || !tokens.refresh_token || tokens.refresh_token.length > 8192) throw new Error("Missing Apple tokens");
    const identity = await verifyAppleIdentityToken(tokens.id_token, expectedNonce);
    if (identity.subject !== expectedSubject) throw new Error("Apple subject mismatch");
    return encryptAppleRefreshToken(tokens.refresh_token);
  } catch {
    throw new AppError(401, "Não foi possível concluir o login com a Apple. Tente novamente.");
  }
}

export async function revokeAppleRefreshToken(tokenEncrypted: string) {
  const response = await fetch(`${APPLE_ISSUER}/auth/revoke`, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.APPLE_AUTH_CLIENT_ID, client_secret: createAppleClientSecret(), token: decryptAppleRefreshToken(tokenEncrypted), token_type_hint: "refresh_token" }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new AppError(502, "Revogação Apple temporariamente indisponível");
}
