import assert from "node:assert/strict";
import test, { after } from "node:test";
import * as Sentry from "@sentry/node";
import type { ErrorEvent } from "@sentry/node";
import { AppError } from "../src/errors/AppError";
import { listAvailableMunicipalityRegionsQuerySchema } from "../src/validators/municipalityRegionValidator";

// Use only local fixtures and disable transport: these tests send no events.
Object.assign(process.env, {
  NODE_ENV: "test",
  SENTRY_DSN: "",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/urbanize_test",
  JWT_SECRET: "sentry-test-jwt-secret-at-least-32-characters",
  EMAIL_VERIFICATION_SECRET: "sentry-test-email-secret-at-least-32-characters",
  PASSWORD_RECOVERY_SECRET: "sentry-test-password-secret-at-least-32-characters",
  SOCIAL_AUTH_SECRET: "sentry-test-social-secret-at-least-32-characters",
  WEB_URL: "http://localhost:3000",
  MAIL_TRANSPORT: "noop",
  IMAGE_STORAGE_PROVIDER: "local",
});
require("../src/instrument");

const beforeSend = Sentry.getClient()?.getOptions().beforeSend;
assert.ok(beforeSend);

function validationError() {
  const result = listAvailableMunicipalityRegionsQuerySchema.safeParse({
    city: "Santa Rosa do Tocantins", state: "TO", district: "a",
  });
  assert.equal(result.success, false);
  if (result.success) throw new Error("Expected invalid district");
  return result.error;
}

function eventWithMechanism(type: string): ErrorEvent {
  return { type: undefined, exception: { values: [{ mechanism: { type, handled: false } }] } };
}

after(async () => { await Sentry.close(1000); });

test("drops actual request validation errors captured automatically by Express", async () => {
  assert.equal(await beforeSend(eventWithMechanism("auto.http.express"), {
    originalException: validationError(),
  }), null);
});

test("keeps unexpected Express errors", async () => {
  const event = eventWithMechanism("auto.http.express");
  assert.equal(await beforeSend(event, { originalException: new Error("Unexpected failure") }), event);
});

for (const statusCode of [403, 404]) {
  test(`drops automatic Express AppError ${statusCode}`, async () => {
    assert.equal(await beforeSend(eventWithMechanism("auto.http.express"), {
      originalException: new AppError(statusCode, "Expected request outcome"),
    }), null);
  });

  test(`keeps manually captured AppError ${statusCode}`, async () => {
    const event = eventWithMechanism("generic");
    assert.equal(await beforeSend(event, {
      originalException: new AppError(statusCode, "Manual investigation"),
    }), event);
  });
}

test("keeps unexpected AppError 500 and unhandled permission errors", async () => {
  const event = eventWithMechanism("auto.http.express");
  assert.equal(await beforeSend(event, {
    originalException: new AppError(500, "Server failure"),
  }), event);
  const unhandled = eventWithMechanism("auto.node.onunhandledrejection");
  assert.equal(await beforeSend(unhandled, {
    originalException: new AppError(403, "Unhandled permission error"),
  }), unhandled);
});

test("keeps manually captured Zod errors", async () => {
  const event = eventWithMechanism("generic");
  assert.equal(await beforeSend(event, { originalException: validationError() }), event);
});

test("keeps Zod errors outside the automatic Express mechanism", async () => {
  const event = eventWithMechanism("auto.node.onunhandledrejection");
  assert.equal(await beforeSend(event, { originalException: validationError() }), event);
});

test("does not filter other errors merely named ZodError", async () => {
  const error = new Error("Unexpected failure");
  error.name = "ZodError";
  const event = eventWithMechanism("auto.http.express");
  assert.equal(await beforeSend(event, { originalException: error }), event);
});

test("continues sanitizing request data on events that are retained", async () => {
  const event: ErrorEvent = {
    ...eventWithMechanism("auto.http.express"),
    user: { email: "fixture@example.invalid" },
    request: {
      url: "https://example.invalid/api/test?token=fixture",
      data: "fixture body",
      cookies: { session: "fixture" },
      query_string: "token=fixture",
      headers: { Authorization: "fixture", Cookie: "fixture", "X-API-Key": "fixture", Accept: "application/json" },
    },
  };
  assert.equal(await beforeSend(event, { originalException: new Error("Unexpected failure") }), event);
  assert.equal(event.user, undefined);
  assert.equal(event.request?.url, "https://example.invalid/api/test");
  assert.equal(event.request?.data, undefined);
  assert.equal(event.request?.cookies, undefined);
  assert.equal(event.request?.query_string, undefined);
  assert.deepEqual(event.request?.headers, { Accept: "application/json" });
});
