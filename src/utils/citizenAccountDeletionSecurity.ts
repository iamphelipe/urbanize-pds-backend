import {
  createHash,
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

export const CITIZEN_ACCOUNT_DELETION_CODE_TTL_MS =
  EMAIL_VERIFICATION_CODE_TTL_MS;

export const CITIZEN_ACCOUNT_DELETION_RESEND_COOLDOWN_MS =
  EMAIL_VERIFICATION_RESEND_COOLDOWN_MS;

export const CITIZEN_ACCOUNT_DELETION_MAX_ATTEMPTS =
  EMAIL_VERIFICATION_MAX_ATTEMPTS;

export const CITIZEN_ACCOUNT_DELETION_GRACE_PERIOD_MS =
  7 * 24 * 60 * 60 * 1000;

const ACCOUNT_DELETION_CODE_PATTERN = /^\d{6}$/;
const ACCOUNT_REACTIVATION_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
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

export function generateCitizenAccountDeletionCode() {
  return generateEmailVerificationCode();
}

export function hashCitizenAccountDeletionCode(
  userId: string,
  code: string,
) {
  return createHmac(
    "sha256",
    env.EMAIL_VERIFICATION_SECRET,
  )
    .update(`citizen-account-deletion:${userId}:${code}`)
    .digest("hex");
}

export function matchesCitizenAccountDeletionCode(
  userId: string,
  code: string,
  expectedHash: string,
) {
  if (!ACCOUNT_DELETION_CODE_PATTERN.test(code)) {
    return false;
  }

  return matchesSha256HexHash(
    hashCitizenAccountDeletionCode(userId, code),
    expectedHash,
  );
}

export function generateCitizenAccountReactivationToken() {
  return randomBytes(32).toString("hex");
}

export function hashCitizenAccountReactivationToken(
  token: string,
) {
  return createHash("sha256")
    .update(token)
    .digest("hex");
}

export function matchesCitizenAccountReactivationToken(
  token: string,
  expectedHash: string,
) {
  if (!ACCOUNT_REACTIVATION_TOKEN_PATTERN.test(token)) {
    return false;
  }

  return matchesSha256HexHash(
    hashCitizenAccountReactivationToken(token),
    expectedHash,
  );
}
