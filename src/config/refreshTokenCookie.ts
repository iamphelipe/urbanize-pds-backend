import type { CookieOptions } from "express";

import { env } from "./env";

type NodeEnvironment = typeof env.NODE_ENV;

const DEVELOPMENT_COOKIE_NAME = "urbanize_refresh_token";
const PRODUCTION_COOKIE_NAME = "__Secure-urbanize_refresh_token";
const REFRESH_TOKEN_PATTERN = /^[A-Fa-f0-9]{128}$/;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export function getRefreshTokenCookieName(
  nodeEnvironment: NodeEnvironment = env.NODE_ENV,
) {
  return nodeEnvironment === "production"
    ? PRODUCTION_COOKIE_NAME
    : DEVELOPMENT_COOKIE_NAME;
}

export function getRefreshTokenCookieOptions(
  nodeEnvironment: NodeEnvironment = env.NODE_ENV,
  maxAgeDays = env.REFRESH_TOKEN_EXPIRES_DAYS,
): CookieOptions {
  const isProduction = nodeEnvironment === "production";

  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: "/api/auth",
    maxAge: maxAgeDays * MILLISECONDS_PER_DAY,
  };
}

export function getRefreshTokenClearCookieOptions(
  nodeEnvironment: NodeEnvironment = env.NODE_ENV,
): CookieOptions {
  const isProduction = nodeEnvironment === "production";

  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: "/api/auth",
  };
}

export function getRefreshTokenFromCookieHeader(
  cookieHeader: string | undefined,
  nodeEnvironment: NodeEnvironment = env.NODE_ENV,
) {
  if (!cookieHeader) {
    return null;
  }

  const cookieName = getRefreshTokenCookieName(nodeEnvironment);
  let matchedToken: string | null = null;
  let alreadyMatched = false;

  for (const rawCookie of cookieHeader.split(";")) {
    const cookie = rawCookie.trim();
    const separatorIndex = cookie.indexOf("=");

    if (separatorIndex <= 0) {
      continue;
    }

    const name = cookie.slice(0, separatorIndex).trim();

    if (name !== cookieName) {
      continue;
    }

    if (alreadyMatched) {
      return null;
    }

    alreadyMatched = true;

    const value = cookie.slice(separatorIndex + 1).trim();

    if (!REFRESH_TOKEN_PATTERN.test(value)) {
      return null;
    }

    matchedToken = value;
  }

  return matchedToken;
}
