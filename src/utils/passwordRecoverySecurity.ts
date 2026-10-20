import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

import { env } from "../config/env";

export const PASSWORD_RECOVERY_CODE_TTL_MS =
  10 * 60 * 1000;

export const PASSWORD_RECOVERY_RESEND_COOLDOWN_MS =
  60 * 1000;

export const PASSWORD_RECOVERY_MAX_ATTEMPTS = 5;

export const PASSWORD_RECOVERY_RESET_TOKEN_TTL_MS =
  15 * 60 * 1000;

const PASSWORD_RECOVERY_CODE_PATTERN = /^\d{6}$/;

const PASSWORD_RECOVERY_RESET_TOKEN_PATTERN =
  /^[a-f0-9]{64}$/;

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

export function generatePasswordRecoveryCode() {
  return randomInt(100000, 1000000).toString();
}

export function hashPasswordRecoveryCode(
  userId: string,
  code: string,
) {
  return createHmac(
    "sha256",
    env.PASSWORD_RECOVERY_SECRET,
  )
    .update(
      ["password-recovery-code", userId, code].join(
        "\0",
      ),
    )
    .digest("hex");
}

export function matchesPasswordRecoveryCode(
  userId: string,
  code: string,
  expectedHash: string,
) {
  if (!PASSWORD_RECOVERY_CODE_PATTERN.test(code)) {
    return false;
  }

  return matchesSha256HexHash(
    hashPasswordRecoveryCode(userId, code),
    expectedHash,
  );
}

export function generatePasswordRecoveryResetToken() {
  return randomBytes(32).toString("hex");
}

export function hashPasswordRecoveryResetToken(
  token: string,
) {
  return createHmac(
    "sha256",
    env.PASSWORD_RECOVERY_SECRET,
  )
    .update(`password-recovery-reset-token:${token}`)
    .digest("hex");
}

export function matchesPasswordRecoveryResetToken(
  token: string,
  expectedHash: string,
) {
  if (
    !PASSWORD_RECOVERY_RESET_TOKEN_PATTERN.test(token)
  ) {
    return false;
  }

  return matchesSha256HexHash(
    hashPasswordRecoveryResetToken(token),
    expectedHash,
  );
}
