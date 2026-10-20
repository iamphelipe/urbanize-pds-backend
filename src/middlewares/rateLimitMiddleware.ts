import { Request, Response } from "express";
import rateLimit from "express-rate-limit";

import { env } from "../config/env";
import { logSecurityEvent } from "../utils/securityLog";

const skipInTestEnvironment = () => env.NODE_ENV === "test";

function getAuthenticatedUserKey(request: Request) {
  return request.user.id;
}

function createRateLimitHandler(message: { success: boolean; message: string }) {
  return (request: Request, response: Response) => {
    logSecurityEvent("rate_limit_triggered", request);

    return response.status(429).json(message);
  };
}

export const registerRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message:
      "Muitas tentativas de cadastro. Tente novamente em alguns minutos.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas tentativas de cadastro. Tente novamente em alguns minutos.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const emailVerificationRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message:
      "Muitas tentativas de verificação. Tente novamente em alguns minutos.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas tentativas de verificação. Tente novamente em alguns minutos.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const emailVerificationResendRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message: "Muitos reenvios de código. Tente novamente mais tarde.",
  },
  handler: createRateLimitHandler({
    success: false,
    message: "Muitos reenvios de código. Tente novamente mais tarde.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const passwordRecoveryRequestRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message:
      "Muitas solicitações de recuperação. Tente novamente em alguns minutos.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas solicitações de recuperação. Tente novamente em alguns minutos.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const passwordRecoveryVerifyRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message:
      "Muitas tentativas de verificação. Tente novamente em alguns minutos.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas tentativas de verificação. Tente novamente em alguns minutos.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const passwordRecoveryResetRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message:
      "Muitas tentativas de redefinição. Tente novamente em alguns minutos.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas tentativas de redefinição. Tente novamente em alguns minutos.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const loginRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message: "Muitas tentativas de login. Tente novamente em 1 minuto.",
  },
  handler: createRateLimitHandler({
    success: false,
    message: "Muitas tentativas de login. Tente novamente em 1 minuto.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const authSessionRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: skipInTestEnvironment,
  message: {
    success: false,
    message: "Muitas operações de sessão. Tente novamente em alguns instantes.",
  },
  handler: createRateLimitHandler({
    success: false,
    message: "Muitas operações de sessão. Tente novamente em alguns instantes.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const adminActionRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: skipInTestEnvironment,
  keyGenerator: getAuthenticatedUserKey,
  message: {
    success: false,
    message:
      "Muitas ações em pouco tempo. Tente novamente em alguns instantes.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas ações em pouco tempo. Tente novamente em alguns instantes.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const uploadActionRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 10,
  skip: skipInTestEnvironment,
  keyGenerator: getAuthenticatedUserKey,
  message: {
    success: false,
    message: "Muitos envios de imagens. Tente novamente em alguns minutos.",
  },
  handler: createRateLimitHandler({
    success: false,
    message: "Muitos envios de imagens. Tente novamente em alguns minutos.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const mediaReadRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  skip: skipInTestEnvironment,
  keyGenerator: getAuthenticatedUserKey,
  message: {
    success: false,
    message:
      "Muitas solicitações de imagens. Tente novamente em alguns instantes.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitas solicitações de imagens. Tente novamente em alguns instantes.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const supportTicketCreateRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  skip: skipInTestEnvironment,
  keyGenerator: getAuthenticatedUserKey,
  message: {
    success: false,
    message:
      "Muitos atendimentos foram abertos. Tente novamente mais tarde.",
  },
  handler: createRateLimitHandler({
    success: false,
    message:
      "Muitos atendimentos foram abertos. Tente novamente mais tarde.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

export const supportMessageRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: skipInTestEnvironment,
  keyGenerator: getAuthenticatedUserKey,
  message: {
    success: false,
    message: "Muitas mensagens em pouco tempo. Aguarde alguns instantes.",
  },
  handler: createRateLimitHandler({
    success: false,
    message: "Muitas mensagens em pouco tempo. Aguarde alguns instantes.",
  }),
  standardHeaders: true,
  legacyHeaders: false,
});
