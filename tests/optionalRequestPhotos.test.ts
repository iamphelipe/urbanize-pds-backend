import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as PrismaClient from "@prisma/client";
import { AppError } from "../src/errors/AppError";

function loadService() {
  const request: any = {
    id: "request", status: "IN_PROGRESS", citizenId: "citizen",
    municipalityId: "municipality", departmentId: "department",
    updatedAt: new Date(), completions: [], images: [],
  };
  const history: any[] = [];
  const snapshot = () => structuredClone(request);
  const tx = {
    $queryRaw: async () => [{ requestSuspendedUntil: null }],
    serviceRequest: {
      create: async ({ data }: any) => { Object.assign(request, data, { status: "RECEIVED" }); return snapshot(); },
      findUnique: async () => snapshot(),
      findUniqueOrThrow: async () => snapshot(),
      updateMany: async ({ where, data }: any) => {
        if (where.status !== request.status) return { count: 0 };
        Object.assign(request, data);
        return { count: 1 };
      },
    },
    serviceRequestImage: { createMany: async ({ data }: any) => { request.images.push(...data); } },
    serviceRequestCompletion: {
      findFirst: async ({ where }: any) => where.status
        ? request.completions.find((completion: any) => completion.status === where.status) ?? null
        : request.completions[0] ?? null,
      create: async ({ data }: any) => {
        const completion = { ...data, id: "completion", status: "PENDING", images: data.images.create };
        request.completions.unshift(completion);
        return completion;
      },
      updateMany: async ({ data }: any) => {
        const completion = request.completions[0];
        if (!completion || completion.status !== "PENDING") return { count: 0 };
        Object.assign(completion, data);
        return { count: 1 };
      },
    },
    serviceRequestHistory: { create: async ({ data }: any) => { history.push(data); } },
  };
  const prisma = {
    municipality: { findFirst: async () => ({ id: "municipality" }) },
    municipalityRegion: { findFirst: async () => null },
    serviceRequest: { findFirst: async () => snapshot() },
    $transaction: async (callback: (client: typeof tx) => unknown) => callback(tx),
  };
  const { outputText } = ts.transpileModule(readFileSync("src/services/serviceRequestService.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const testModule = { exports: {} as typeof import("../src/services/serviceRequestService") };
  new Function("module", "exports", "require", outputText)(testModule, testModule.exports, (id: string) => {
    if (id === "@prisma/client") return PrismaClient;
    if (id === "../lib/prisma") return { prisma };
    if (id === "../errors/AppError") return { AppError };
    if (id === "./municipalityRegionService") return { normalizeMunicipalityRegionName: (value: string) => value.trim().toLowerCase() };
    if (id === "./mediaStorageTaskService") return { cancelUploadRollbackTasks: async () => undefined };
    if (id === "./notificationService") return new Proxy({}, { get: () => async () => undefined });
    return {};
  });
  return { service: testModule.exports, request, history };
}

for (const count of [0, 1, 5]) {
  test(`cidadão registra solicitação com ${count} fotos`, async () => {
    const { service } = loadService();
    const imageUrls = Array.from({ length: count }, (_, index) => `/uploads/${index}.jpg`);
    const result = await service.createServiceRequestWithMetadata({
      categoryId: "OTHER",
      description: "Farmácia municipal sem dipirona disponível.", citizenId: "citizen", imageUrls,
      latitude: -10, longitude: -48, city: "Cidade", state: "TO", street: "Rua A", district: "Centro",
    });
    assert.equal(result.created, true);
    assert.deepEqual(result.serviceRequest?.images.map((image: any) => image.imageUrl), imageUrls);
  });

  test(`executor envia ${count} fotos e permanece aguardando revisão`, async () => {
    const { service, history } = loadService();
    const result = await service.completeExecutorServiceRequestService({
      serviceRequestId: "request", executorId: "executor",
      imageUrls: Array.from({ length: count }, (_, index) => `/uploads/${index}.jpg`),
    });
    assert.equal(result.status, "WAITING_DEPARTMENT_VALIDATION");
    assert.equal(result.completion.status, "PENDING");
    assert.equal(result.completion.images.length, count);
    assert.doesNotMatch(history[0].note, /com foto/);
  });
}

test("executor continua impedido de enviar mais de cinco fotos", async () => {
  const { service, request } = loadService();
  await assert.rejects(service.completeExecutorServiceRequestService({
    serviceRequestId: "request", executorId: "executor", imageUrls: Array(6).fill("/uploads/a.jpg"),
  }), (error: unknown) => error instanceof AppError && error.statusCode === 400);
  assert.equal(request.status, "IN_PROGRESS");
  assert.equal(request.completions.length, 0);
});

for (const action of ["approve", "reject"] as const) {
  test(`secretaria pode ${action} uma conclusão sem fotos`, async () => {
    const { service } = loadService();
    await service.completeExecutorServiceRequestService({ serviceRequestId: "request", executorId: "executor", imageUrls: [] });
    const data = { serviceRequestId: "request", departmentManagerId: "secretary", municipalityId: "municipality", departmentId: "department" };
    const result = action === "approve"
      ? await service.validateDepartmentCompletion(data)
      : await service.rejectDepartmentCompletion({ ...data, reason: "O atendimento precisa ser finalizado." });
    assert.equal(result.status, action === "approve" ? "COMPLETED" : "IN_PROGRESS");
    assert.equal(result.completion.status, action === "approve" ? "APPROVED" : "REJECTED");
    assert.equal(result.completion.reviewedById, "secretary");
    assert.deepEqual(result.completion.images, []);
    await assert.rejects(service.validateDepartmentCompletion(data), (error: unknown) => error instanceof AppError && error.statusCode === 409);
  });

  test(`secretaria não pode ${action} uma demanda sem conclusão pendente`, async () => {
    const { service, request } = loadService();
    request.status = "WAITING_DEPARTMENT_VALIDATION";
    const data = { serviceRequestId: "request", departmentManagerId: "secretary", municipalityId: "municipality", departmentId: "department" };
    await assert.rejects(action === "approve"
      ? service.validateDepartmentCompletion(data)
      : service.rejectDepartmentCompletion({ ...data, reason: "O atendimento precisa ser finalizado." }),
    (error: unknown) => error instanceof AppError && error.statusCode === 409);
  });
}
