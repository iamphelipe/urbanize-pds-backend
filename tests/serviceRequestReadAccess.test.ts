import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as PrismaClient from "@prisma/client";
import { AppError } from "../src/errors/AppError";
import express from "express";
import { once } from "node:events";
import { errorMiddleware } from "../src/middlewares/errorMiddleware";

interface ReadUser {
  id: string;
  role: string;
  municipalityId?: string;
  departmentId?: string;
}

interface ReadService {
  findServiceRequestById: (id: string, user: ReadUser) => Promise<{ id: string }>;
  listServiceRequestHistory: (id: string, user: ReadUser) => Promise<unknown[]>;
}

function loadService(serviceRequest: Record<string, unknown> | null, databaseError?: Error) {
  let historyReads = 0;
  const prisma = {
    serviceRequest: { findUnique: async () => {
      if (databaseError) throw databaseError;
      return serviceRequest;
    } },
    serviceRequestHistory: { findMany: async () => { historyReads++; return []; } },
    serviceRequestExecutor: { findFirst: async () => null },
  };
  const source = readFileSync("src/services/serviceRequestService.ts", "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const testModule = { exports: {} as ReadService };
  new Function("module", "exports", "require", outputText)(testModule, testModule.exports, (id: string) => {
    if (id === "@prisma/client") return PrismaClient;
    if (id === "../lib/prisma") return { prisma };
    if (id === "../errors/AppError") return { AppError };
    // Other services are not called by the read authorization paths.
    return {};
  });
  return { ...testModule.exports, historyReads: () => historyReads };
}

const request = {
  id: "request", municipalityId: "goiania", departmentId: "department-a",
  citizenId: "citizen-a", executors: [], completions: [],
};
const manager = { id: "manager", role: "MANAGER", municipalityId: "goiania" };

function hasStatus(statusCode: number) {
  return (error: unknown) => error instanceof AppError && error.statusCode === statusCode;
}

test("admin and own-municipality manager can read details and history", async () => {
  const service = loadService(request);
  for (const user of [{ id: "admin", role: "ADMIN" }, manager]) {
    assert.equal((await service.findServiceRequestById("request", user)).id, "request");
    assert.deepEqual(await service.listServiceRequestHistory("request", user), []);
  }
  assert.equal(service.historyReads(), 2);
});

test("manager from another municipality gets 403 on details and history", async () => {
  const service = loadService(request);
  const user = { ...manager, municipalityId: "aparecida" };
  await assert.rejects(service.findServiceRequestById("request", user), hasStatus(403));
  await assert.rejects(service.listServiceRequestHistory("request", user), hasStatus(403));
  assert.equal(service.historyReads(), 0);
});

test("missing request returns 404 on both reads", async () => {
  const service = loadService(null);
  await assert.rejects(service.findServiceRequestById("missing", manager), hasStatus(404));
  await assert.rejects(service.listServiceRequestHistory("missing", manager), hasStatus(404));
  assert.equal(service.historyReads(), 0);
});

test("secretariat, executor and citizen restrictions remain enforced", async () => {
  const service = loadService(request);
  for (const user of [
    { id: "secretary", role: "DEPARTMENT_MANAGER", municipalityId: "goiania", departmentId: "department-b" },
    { id: "secretary", role: "DEPARTMENT_MANAGER", municipalityId: "aparecida", departmentId: "department-a" },
    { id: "secretary", role: "DEPARTMENT_MANAGER" },
    { id: "executor", role: "EXECUTOR" },
    { id: "citizen-b", role: "CITIZEN" },
  ]) {
    await assert.rejects(service.findServiceRequestById("request", user), hasStatus(403));
    await assert.rejects(service.listServiceRequestHistory("request", user), hasStatus(403));
  }
  assert.equal(service.historyReads(), 0);
});

test("unexpected database failures remain unexpected", async () => {
  const error = new Error("Database unavailable");
  const service = loadService(request, error);
  await assert.rejects(service.findServiceRequestById("request", manager), (actual: unknown) => actual === error);
  await assert.rejects(service.listServiceRequestHistory("request", manager), (actual: unknown) => actual === error);
});

test("Express returns 403 for cross-municipality reads and 404 for missing requests", async () => {
  const app = express();
  app.get("/requests/:id", async (req, res) => {
    const service = loadService(req.params.id === "missing" ? null : request);
    res.json(await service.findServiceRequestById(req.params.id, {
      ...manager, municipalityId: "aparecida",
    }));
  });
  app.use(errorMiddleware);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    for (const [id, status] of [["request", 403], ["missing", 404]] as const) {
      const response: globalThis.Response = await fetch(`http://127.0.0.1:${address.port}/requests/${id}`);
      assert.equal(response.status, status);
      assert.equal((await response.json()).success, false);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
