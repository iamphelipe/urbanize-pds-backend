import type { Request, Response } from "express";
import rateLimit from "express-rate-limit";

import { env } from "../config/env";
import { logSecurityEvent } from "../utils/securityLog";

const skipInTestEnvironment = () =>
  env.NODE_ENV === "test";

function getAuthenticatedUserKey(request: Request) {
  return request.user.id;
}

function createRateLimitHandler(message: { success: boolean; message: string }) {
  return (request: Request, response: Response) => {
    logSecurityEvent("rate_limit_triggered", request);

    return response.status(429).json(message);
  };
}

export const accountDeletionCodeRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  skip: skipInTestEnvironment,
  keyGenerator: getAuthenticatedUserKey,
  message: {
    success: false,
    message:
      "Muitos envios de código de exclusão. Tente novamente mais tarde.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitos envios de código de exclusão. Tente novamente mais tarde.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const accountDeletionConfirmationRateLimit =
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    skip: skipInTestEnvironment,
    keyGenerator: getAuthenticatedUserKey,
    message: {
      success: false,
      message:
        "Muitas tentativas de confirmação. Tente novamente mais tarde.",
    },
    handler: createRateLimitHandler({
      success: false,
      message:
        "Muitas tentativas de confirmação. Tente novamente mais tarde.",
    }),
    standardHeaders: true,
    legacyHeaders: false,
  });

export const accountReactivationRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message:
      "Muitas tentativas de reativação. Tente novamente mais tarde.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas tentativas de reativação. Tente novamente mais tarde.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});
