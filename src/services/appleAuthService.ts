import { randomBytes } from "node:crypto";
import { AuthProvider } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { AppError } from "../errors/AppError";
import { appleChallengeHash, assertAppleAuthenticationConfigured, exchangeAppleAuthorizationCode, verifyAppleIdentityToken, type AppleAuthenticationData } from "./appleIdentityService";
import { startSocialAuthentication } from "./socialAuthService";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export async function createAppleAuthenticationChallenge() {
  assertAppleAuthenticationConfigured();
  const now = new Date();
  await prisma.appleAuthenticationChallenge.deleteMany({ where: { expiresAt: { lte: now } } });
  const challengeToken = randomBytes(32).toString("hex");
  const nonce = appleChallengeHash(challengeToken);
  await prisma.appleAuthenticationChallenge.create({ data: { tokenHash: nonce, expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS) } });
  return { challengeToken, nonce, expiresInSeconds: CHALLENGE_TTL_MS / 1000 };
}

export async function startAppleAuthentication(data: AppleAuthenticationData) {
  assertAppleAuthenticationConfigured();
  const nonce = appleChallengeHash(data.challengeToken);
  const identity = await verifyAppleIdentityToken(data.idToken, nonce);
  const claim = await prisma.appleAuthenticationChallenge.deleteMany({ where: { tokenHash: nonce, expiresAt: { gt: new Date() } } });
  if (claim.count !== 1) throw new AppError(401, "A sessão de login com Apple expirou. Inicie novamente.");
  const providerRefreshTokenEncrypted = await exchangeAppleAuthorizationCode(data.authorizationCode, identity.subject, nonce);
  return startSocialAuthentication(data.idToken, async () => ({ ...identity, name: data.name, providerRefreshTokenEncrypted }), AuthProvider.APPLE);
}
