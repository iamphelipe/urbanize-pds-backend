import * as Sentry from "@sentry/node";
import { ZodError } from "zod";

import { env } from "./config/env";
import { AppError } from "./errors/AppError";

const sensitiveHeaders = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
]);

Sentry.init({
  dsn: env.SENTRY_DSN || undefined,
  enabled: Boolean(env.SENTRY_DSN),
  environment: env.NODE_ENV,

  // Não enviar PII automaticamente.
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: {
      request: false,
      response: false,
    },
    httpBodies: [],
    urlQueryParams: false,
    genAI: {
      inputs: false,
      outputs: false,
    },
    databaseQueryData: false,
    queues: false,
    graphQL: {
      document: false,
      variables: false,
    },
  },

  beforeSend(event, hint) {
    // Validações (400), acessos negados (403) e recursos ausentes (404)
    // são respostas esperadas. Filtrar somente a captura automática do Express.
    const isAutomaticExpressError = event.exception?.values?.some(
      (exception) => exception.mechanism?.type === "auto.http.express",
    );

    const isExpectedRequestError =
      hint.originalException instanceof ZodError ||
      (hint.originalException instanceof AppError &&
        (hint.originalException.statusCode === 403 ||
          hint.originalException.statusCode === 404));

    if (isExpectedRequestError && isAutomaticExpressError) {
      return null;
    }

    // Não enviar identificação automática de usuário nesta primeira fase.
    event.user = undefined;

    if (event.request) {
      // Não enviar body, cookies ou query string.
      event.request.data = undefined;
      event.request.cookies = undefined;
      event.request.query_string = undefined;

      // Remove parâmetros da URL.
      if (event.request.url) {
        event.request.url = event.request.url.split("?")[0];
      }

      // Remove headers sensíveis.
      if (event.request.headers) {
        const sanitizedHeaders = { ...event.request.headers };

        for (const header of Object.keys(sanitizedHeaders)) {
          if (sensitiveHeaders.has(header.toLowerCase())) {
            delete sanitizedHeaders[header];
          }
        }

        event.request.headers = sanitizedHeaders;
      }
    }

    return event;
  },
});
