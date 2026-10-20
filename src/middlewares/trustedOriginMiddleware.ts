import type {
  NextFunction,
  Request,
  Response,
} from "express";

import { env } from "../config/env";

const trustedWebOrigin = new URL(env.WEB_URL).origin;

function parseOrigin(value: string) {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function rejectUntrustedOrigin(response: Response) {
  return response.status(403).json({
    success: false,
    message: "Origem da requisição não permitida",
  });
}

export function trustedOriginMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const originHeader = request.get("origin");

  if (originHeader) {
    const requestOrigin = parseOrigin(originHeader);

    if (requestOrigin !== trustedWebOrigin) {
      return rejectUntrustedOrigin(response);
    }

    return next();
  }

  const refererHeader = request.get("referer");

  if (refererHeader) {
    const requestOrigin = parseOrigin(refererHeader);

    if (requestOrigin !== trustedWebOrigin) {
      return rejectUntrustedOrigin(response);
    }

    return next();
  }

  if (request.get("sec-fetch-site") === "cross-site") {
    return rejectUntrustedOrigin(response);
  }

  // Facilita testes, Postman e desenvolvimento local sem navegador.
  // Em produção, operações com o cookie exigem origem comprovada.
  if (env.NODE_ENV === "production") {
    return rejectUntrustedOrigin(response);
  }

  return next();
}