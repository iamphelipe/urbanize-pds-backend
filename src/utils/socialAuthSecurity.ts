import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { env } from "../config/env";
import {
  EMAIL_VERIFICATION_CODE_TTL_MS,
  EMAIL_VERIFICATION_MAX_ATTEMPTS,
  EMAIL_VERIFICATION_RESEND_COOLDOWN_MS,
  generateEmailVerificationCode,
} from "./emailVerificationCode";

export const SOCIAL_AUTH_REGISTRATION_TTL_MS =
  15 * 60 * 1000;

export const SOCIAL_AUTH_ACCOUNT_LINK_TTL_MS =
  EMAIL_VERIFICATION_CODE_TTL_MS;

export const SOCIAL_AUTH_RESEND_COOLDOWN_MS =
  EMAIL_VERIFICATION_RESEND_COOLDOWN_MS;

export const SOCIAL_AUTH_MAX_ATTEMPTS =
  EMAIL_VERIFICATION_MAX_ATTEMPTS;

const SOCIAL_AUTH_CONTINUATION_TOKEN_PATTERN =
  /^[a-f0-9]{64}$/;

const SOCIAL_AUTH_LINK_CODE_PATTERN = /^\d{6}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

function matchesSha256HexHash(
  actualHash: string,
  expectedHash: string,
) {
  if (
    !SHA256_HEX_PATTERN.test(actualHash) ||
    !SHA256_HEX_PATTERN.test(expectedHash)
  ) {
    return false;
  }

  const actualBuffer = Buffer.from(actualHash, "hex");
  const expectedBuffer = Buffer.from(expectedHash, "hex");

  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

export function generateSocialAuthContinuationToken() {
  return randomBytes(32).toString("hex");
}

export function hashSocialAuthContinuationToken(
  token: string,
) {
  return createHmac("sha256", env.SOCIAL_AUTH_SECRET)
    .update(`social-auth-continuation:${token}`)
    .digest("hex");
}

export function matchesSocialAuthContinuationToken(
  token: string,
  expectedHash: string,
) {
  if (!SOCIAL_AUTH_CONTINUATION_TOKEN_PATTERN.test(token)) {
    return false;
  }

  return matchesSha256HexHash(
    hashSocialAuthContinuationToken(token),
    expectedHash,
  );
}

export function generateSocialAuthLinkCode() {
  return generateEmailVerificationCode();
}

export function hashSocialAuthLinkCode(
  provider: string,
  providerSubject: string,
  normalizedEmail: string,
  code: string,
) {
  return createHmac("sha256", env.SOCIAL_AUTH_SECRET)
    .update(
      [
        "social-auth-link",
        provider,
        providerSubject,
        normalizedEmail,
        code,
      ].join("\0"),
    )
    .digest("hex");
}

export function matchesSocialAuthLinkCode(
  provider: string,
  providerSubject: string,
  normalizedEmail: string,
  code: string,
  expectedHash: string,
) {
  if (!SOCIAL_AUTH_LINK_CODE_PATTERN.test(code)) {
    return false;
  }

  return matchesSha256HexHash(
    hashSocialAuthLinkCode(
      provider,
      providerSubject,
      normalizedEmail,
      code,
    ),
    expectedHash,
  );
}
