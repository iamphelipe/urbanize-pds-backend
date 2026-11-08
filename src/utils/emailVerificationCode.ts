import {
  createHmac,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

import { env } from "../config/env";

export const EMAIL_VERIFICATION_CODE_TTL_MS =
  10 * 60 * 1000;

export const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS =
  60 * 1000;

export const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;

const EMAIL_VERIFICATION_CODE_PATTERN = /^\d{6}$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

export function generateEmailVerificationCode() {
  return randomInt(100000, 1000000).toString();
}

export function hashEmailVerificationCode(
  normalizedEmail: string,
  code: string,
) {
  return createHmac(
    "sha256",
    env.EMAIL_VERIFICATION_SECRET,
  )
    .update(`${normalizedEmail}:${code}`)
    .digest("hex");
}

export function matchesEmailVerificationCode(
  normalizedEmail: string,
  code: string,
  expectedHash: string,
  currentEmailCode?: string,
) {
  if (
    !EMAIL_VERIFICATION_CODE_PATTERN.test(code) ||
    (currentEmailCode !== undefined && !EMAIL_VERIFICATION_CODE_PATTERN.test(currentEmailCode)) ||
    !SHA256_HEX_PATTERN.test(expectedHash)
  ) {
    return false;
  }

  const actualBuffer = Buffer.from(
    hashEmailVerificationCode(normalizedEmail, currentEmailCode ? `${currentEmailCode}:${code}` : code),
    "hex",
  );

  const expectedBuffer = Buffer.from(expectedHash, "hex");

  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}
