import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { ServiceRequestStatus, UserRole } from "@prisma/client";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";

const prefix = `secretary-flow-${randomUUID()}`;
let server: Server;
let baseUrl = "";
let municipalityId = "";
let otherMunicipalityId = "";
let departmentId = "";
let otherDepartmentId = "";
let secretary: { id: string; token: string };
let secondSecretary: { id: string; token: string };
let outsider: { id: string; token: string };
let crossDepartment: { id: string; token: string };
let manager: { id: string; token: string };
let executor: { id: string; token: string };
let citizen: { id: string; token: string };

async function user(role: UserRole, municipality = municipalityId, department: string | null = departmentId) {
  const id = randomUUID();
  await prisma.user.create({ data: {
    id, name: `${prefix}-${role}`, email: `${id}@example.test`, cpf: id,
    role, municipalityId: role === "CITIZEN" ? null : municipality,
    departmentId: ["EXECUTOR", "DEPARTMENT_MANAGER"].includes(role) ? department : null,
  } });
  const token = jwt.sign({ id, role, sessionVersion: 0 }, env.JWT_SECRET, {
    subject: id, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: "15m",
  });
  return { id, token };
}

async function demand(status: ServiceRequestStatus = "FORWARDED_TO_DEPARTMENT") {
  return prisma.serviceRequest.create({ data: {
    description: "Reparar pavimentação da rua", latitude: -10, longitude: -48,
    street: "Rua dos testes", district: "Centro", city: prefix, state: "TO",
    municipalityId, departmentId, citizenId: citizen.id, status,
  } });
}

async function api(path: string, token: string, method = "GET", body?: FormData) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method, headers: { Authorization: `Bearer ${token}` }, ...(body ? { body } : {}),
  });
  return { status: response.status, body: await response.json() as any };
}

function proof(fields: Record<string, string> = {}, photoCount = 0) {
  const body = new FormData();
  for (const [key, value] of Object.entries({
    origin: "SECRETARY", note: "Serviço executado e vistoriado no local.",
    performedAt: new Date().toISOString(), responsibilityAccepted: "true", ...fields,
  })) body.set(key, value);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  for (let i = 0; i < photoCount; i++) body.append("photos", new Blob([new Uint8Array(png)], { type: "image/png" }), `proof-${i}.png`);
  return body;
}

before(async () => {
  municipalityId = (await prisma.municipality.create({ data: { name: prefix, state: "TO" } })).id;
  otherMunicipalityId = (await prisma.municipality.create({ data: { name: `${prefix}-other`, state: "TO" } })).id;
  departmentId = (await prisma.department.create({ data: { name: "Obras", municipalityId } })).id;
  otherDepartmentId = (await prisma.department.create({ data: { name: "Saúde", municipalityId } })).id;
  const outsideDepartment = await prisma.department.create({ data: { name: "Obras", municipalityId: otherMunicipalityId } });
  secretary = await user("DEPARTMENT_MANAGER");
  secondSecretary = await user("DEPARTMENT_MANAGER");
  outsider = await user("DEPARTMENT_MANAGER", otherMunicipalityId, outsideDepartment.id);
  crossDepartment = await user("DEPARTMENT_MANAGER", municipalityId, otherDepartmentId);
  manager = await user("MANAGER");
  executor = await user("EXECUTOR");
  citizen = await user("CITIZEN");
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (municipalityId) {
    const scope = { municipalityId: { in: [municipalityId, otherMunicipalityId] } };
    const requests = await prisma.serviceRequest.findMany({ where: scope, select: { id: true } });
    const requestIds = requests.map(({ id }) => id);
    await prisma.notification.deleteMany({ where: scope });
    await prisma.serviceRequestHistory.deleteMany({ where: { serviceRequestId: { in: requestIds } } });
    await prisma.serviceRequestExecutor.deleteMany({ where: { serviceRequestId: { in: requestIds } } });
    await prisma.serviceRequestCompletion.deleteMany({ where: { serviceRequestId: { in: requestIds } } });
    await prisma.serviceRequestImage.deleteMany({ where: { serviceRequestId: { in: requestIds } } });
    await prisma.serviceRequest.deleteMany({ where: scope });
    await prisma.thirdPartyProvider.deleteMany({ where: scope });
    await prisma.user.deleteMany({ where: { OR: [scope, { id: citizen.id }] } });
    await prisma.department.deleteMany({ where: scope });
    await prisma.municipality.deleteMany({ where: { id: { in: [municipalityId, otherMunicipalityId] } } });
  }
  await prisma.$disconnect();
});

describe("Execução declarada pelo secretário", () => {
  it("assume execução sem mudar o perfil nem criar executor fictício; repetição é idempotente", async () => {
    const request = await demand();
    const response = await api(`/service-requests/${request.id}/assume-execution`, secretary.token, "PATCH");
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "IN_PROGRESS");
    assert.equal(response.body.secretaryExecutorId, secretary.id);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: secretary.id } })).role, "DEPARTMENT_MANAGER");
    assert.equal(await prisma.serviceRequestExecutor.count({ where: { serviceRequestId: request.id } }), 0);
    assert.equal((await api(`/service-requests/${request.id}/assume-execution`, secretary.token, "PATCH")).status, 200);
    assert.equal(await prisma.serviceRequestHistory.count({ where: { serviceRequestId: request.id } }), 1);
  });

  it("conclui o próprio serviço sem fotos, com aprovação automática, autor e eventos de auditoria", async () => {
    const request = await demand();
    const response = await api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof());
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "COMPLETED");
    const completion = response.body.completion;
    assert.equal(completion.status, "APPROVED");
    assert.equal(completion.origin, "SECRETARY");
    assert.equal(completion.approvalMethod, "SECRETARY_DECLARATION");
    assert.equal(completion.executorId, secretary.id);
    assert.equal(completion.submittedById, secretary.id);
    assert.equal(completion.responsibleSecretaryId, secretary.id);
    assert.equal(completion.reviewedById, null);
    assert.ok(completion.reviewedAt && completion.performedAt);
    assert.equal(completion.images.length, 0);
    const history = await prisma.serviceRequestHistory.findMany({ where: { serviceRequestId: request.id } });
    assert.equal(history.length, 2);
    assert.ok(history.some((event) => event.changedById === secretary.id));
    assert.ok(history.some((event) => event.changedById === null && event.note?.includes("Aprovação automática")));
    const detail = await api(`/service-requests/${request.id}`, secretary.token);
    assert.equal(detail.body.completion.submittedBy.id, secretary.id);
    const publicDetail = await api(`/service-requests/${request.id}`, citizen.token);
    assert.equal(publicDetail.body.status, "COMPLETED");
    assert.equal(publicDetail.body.completion, undefined);
    assert.equal(publicDetail.body.secretaryExecutorId, undefined);
  });

  it("registra terceiro sem conta, reutiliza cadastro e preserva a identificação original", async () => {
    const userCount = await prisma.user.count();
    const request = await demand();
    const response = await api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof({
      origin: "THIRD_PARTY", thirdPartyName: "Empresa de Manutenção", thirdPartyDocument: "Identificação 123", externalReference: "OS 2026/10",
    }));
    assert.equal(response.status, 200);
    assert.equal(response.body.completion.executorId, null);
    assert.equal(response.body.completion.status, "APPROVED");
    assert.equal(response.body.completion.images.length, 0);
    const providerId = response.body.completion.thirdPartyProviderId;
    assert.ok(providerId);
    assert.equal(await prisma.user.count(), userCount);
    const second = await demand();
    const reused = await api(`/service-requests/${second.id}/department-completion`, secretary.token, "PATCH", proof({
      origin: "SECRETARY_AND_THIRD_PARTY", thirdPartyProviderId: providerId,
    }));
    assert.equal(reused.status, 200);
    assert.equal(reused.body.completion.executorId, secretary.id);
    assert.equal(reused.body.completion.status, "APPROVED");
    assert.equal(reused.body.completion.images.length, 0);
    assert.equal(await prisma.thirdPartyProvider.count({ where: { municipalityId } }), 1);
    const history = await api(`/third-party-providers/${providerId}/history`, secretary.token);
    assert.equal(history.status, 200);
    assert.equal(history.body.length, 2);
    await prisma.thirdPartyProvider.update({ where: { id: providerId }, data: { name: "Nome alterado" } });
    const detail = await api(`/service-requests/${request.id}`, secretary.token);
    assert.equal(detail.body.completion.executionSnapshot.thirdParty.name, "Empresa de Manutenção");
    assert.equal((await api(`/third-party-providers/${providerId}/history`, outsider.token)).status, 404);
    const otherDepartmentHistory = await api(`/third-party-providers/${providerId}/history`, crossDepartment.token);
    assert.equal(otherDepartmentHistory.status, 200);
    assert.equal(otherDepartmentHistory.body.length, 0);
    const managerHistory = await api(`/third-party-providers/${providerId}/history`, manager.token);
    assert.equal(managerHistory.body.length, 2);
  });

  it("recusa ações de gestor, executor e cidadão, e bloqueia outra secretaria ou município", async () => {
    const request = await demand();
    for (const actor of [manager, executor, citizen]) {
      assert.equal((await api(`/service-requests/${request.id}/assume-execution`, actor.token, "PATCH")).status, 403);
      assert.equal((await api(`/service-requests/${request.id}/department-completion`, actor.token, "PATCH", proof())).status, 403);
    }
    for (const actor of [outsider, crossDepartment]) {
      assert.equal((await api(`/service-requests/${request.id}/assume-execution`, actor.token, "PATCH")).status, 404);
      assert.equal((await api(`/service-requests/${request.id}/department-completion`, actor.token, "PATCH", proof())).status, 404);
    }
    assert.equal((await api("/third-party-providers", citizen.token)).status, 403);
    assert.equal((await api("/third-party-providers", executor.token)).status, 403);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "FORWARDED_TO_DEPARTMENT");
  });

  it("não permite que outro secretário declare como própria a execução assumida", async () => {
    const request = await demand();
    await api(`/service-requests/${request.id}/assume-execution`, secretary.token, "PATCH");
    assert.equal((await api(`/service-requests/${request.id}/assume-execution`, secondSecretary.token, "PATCH")).status, 409);
    assert.equal((await api(`/service-requests/${request.id}/department-completion`, secondSecretary.token, "PATCH", proof())).status, 409);
  });

  it("aceita fotos opcionais de clientes anteriores sem mudar a aprovação automática", async () => {
    const request = await demand();
    const response = await api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof({}, 1));
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "COMPLETED");
    assert.equal(response.body.completion.status, "APPROVED");
    assert.equal(response.body.completion.images.length, 1);
  });

  it("exige aceite, descrição, data válida e identificação do terceiro mesmo sem fotos", async () => {
    for (const [fields, photos] of [
      [{ responsibilityAccepted: "false" }, 0], [{ note: "Curto" }, 0],
      [{ performedAt: new Date(Date.now() + 3_600_000).toISOString() }, 0],
      [{ origin: "THIRD_PARTY" }, 0], [{ origin: "SECRETARY", thirdPartyName: "Empresa" }, 0],
      [{ status: "APPROVED" }, 0],
    ] as [Record<string, string>, number][]) {
      const request = await demand();
      const response = await api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof(fields, photos));
      assert.equal(response.status, 400, JSON.stringify(response.body));
      assert.equal(await prisma.serviceRequestCompletion.count({ where: { serviceRequestId: request.id } }), 0);
    }
  });

  it("não contorna comprovação pendente nem conclui demanda encerrada ou devolvida", async () => {
    for (const status of ["WAITING_DEPARTMENT_VALIDATION", "COMPLETED", "CANCELED", "RETURNED"] as ServiceRequestStatus[]) {
      const request = await demand(status);
      assert.equal((await api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof())).status, 409);
      assert.equal((await api(`/service-requests/${request.id}/assume-execution`, secretary.token, "PATCH")).status, 409);
    }
    const inconsistent = await demand("IN_PROGRESS");
    await prisma.serviceRequestCompletion.create({ data: { serviceRequestId: inconsistent.id, executorId: executor.id } });
    assert.equal((await api(`/service-requests/${inconsistent.id}/department-completion`, secretary.token, "PATCH", proof())).status, 409);
  });

  it("não vincula terceiro de outro município e reverte a tentativa inteira", async () => {
    const provider = await prisma.thirdPartyProvider.create({ data: { name: "Terceiro externo", municipalityId: otherMunicipalityId } });
    const request = await demand();
    const response = await api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof({
      origin: "THIRD_PARTY", thirdPartyProviderId: provider.id,
    }));
    assert.equal(response.status, 404);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "FORWARDED_TO_DEPARTMENT");
    assert.equal(await prisma.serviceRequestHistory.count({ where: { serviceRequestId: request.id } }), 0);
    assert.equal(await prisma.serviceRequestCompletion.count({ where: { serviceRequestId: request.id } }), 0);
  });

  it("duas conclusões concorrentes produzem uma única comprovação e aprovação", async () => {
    const request = await demand();
    const results = await Promise.all([
      api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof()),
      api(`/service-requests/${request.id}/department-completion`, secretary.token, "PATCH", proof()),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
    assert.equal(await prisma.serviceRequestCompletion.count({ where: { serviceRequestId: request.id } }), 1);
    assert.equal(await prisma.serviceRequestHistory.count({ where: { serviceRequestId: request.id } }), 2);
  });

  it("mantém o envio do executor pendente e protege dados internos do terceiro", async () => {
    const request = await demand("IN_PROGRESS");
    await prisma.serviceRequestExecutor.create({ data: { serviceRequestId: request.id, executorId: executor.id, assignedById: secretary.id } });
    const response = await api(`/service-requests/${request.id}/complete`, executor.token, "PATCH", proof());
    assert.equal(response.status, 200);
    assert.equal(response.body.status, "WAITING_DEPARTMENT_VALIDATION");
    assert.equal(response.body.completion.status, "PENDING");
    assert.equal(response.body.completion.approvalMethod, "MANUAL_REVIEW");
    assert.equal(response.body.completion.submittedById, executor.id);
    assert.deepEqual(response.body.completion.images, []);
    const thirdPartyRequest = await demand("IN_PROGRESS");
    await prisma.serviceRequestExecutor.create({ data: { serviceRequestId: thirdPartyRequest.id, executorId: executor.id, assignedById: secretary.id } });
    await api(`/service-requests/${thirdPartyRequest.id}/department-completion`, secretary.token, "PATCH", proof({
      origin: "THIRD_PARTY", thirdPartyName: "Empresa", thirdPartyDocument: "Documento interno", externalReference: "Contrato interno",
    }));
    const executorDetail = await api(`/service-requests/${thirdPartyRequest.id}`, executor.token);
    assert.equal(executorDetail.status, 200);
    assert.equal(executorDetail.body.completion.executionSnapshot.thirdParty.name, "Empresa");
    assert.equal(executorDetail.body.completion.executionSnapshot.thirdParty.document, undefined);
    assert.equal(executorDetail.body.completion.externalReference, null);
  });

  it("registra solicitação de cidadão sem fotos e preserva a idempotência", async () => {
    const form = () => {
      const body = new FormData();
      for (const [key, value] of Object.entries({
        categoryId: "OTHER", description: "Farmácia municipal sem dipirona disponível para atendimento.",
        clientRequestId: `${prefix}-no-photos`, latitude: "-10", longitude: "-48",
        street: "Rua dos testes", district: "Centro", city: prefix, state: "TO",
      })) body.set(key, value);
      return body;
    };
    const first = await api("/service-requests", citizen.token, "POST", form());
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual(first.body.images, []);
    const replay = await api("/service-requests", citizen.token, "POST", form());
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.id, first.body.id);
    assert.deepEqual(replay.body.images, []);
    const invalid = form();
    invalid.set("description", "curta");
    assert.equal((await api("/service-requests", citizen.token, "POST", invalid)).status, 400);
  });

  for (const action of ["validate-completion", "reject-completion"]) {
    it(`permite ${action} para conclusão sem fotos e mantém a revisão obrigatória`, async () => {
      const request = await demand("IN_PROGRESS");
      await prisma.serviceRequestExecutor.create({ data: { serviceRequestId: request.id, executorId: executor.id, assignedById: secretary.id } });
      const submitted = await api(`/service-requests/${request.id}/complete`, executor.token, "PATCH", new FormData());
      assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
      assert.equal(submitted.body.status, "WAITING_DEPARTMENT_VALIDATION");
      assert.equal(submitted.body.completion.status, "PENDING");
      assert.deepEqual(submitted.body.completion.images, []);
      const reason = "O atendimento ainda precisa ser finalizado no local.";
      const review = (token: string) => fetch(`${baseUrl}/api/service-requests/${request.id}/${action}`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(action === "reject-completion" ? { reason } : {}),
      });
      assert.equal((await review(crossDepartment.token)).status, 404);
      const result = await review(secretary.token);
      const body = await result.json() as any;
      assert.equal(result.status, 200, JSON.stringify(body));
      assert.equal(body.status, action === "validate-completion" ? "COMPLETED" : "IN_PROGRESS");
      assert.equal(body.completion.status, action === "validate-completion" ? "APPROVED" : "REJECTED");
      assert.equal(body.completion.reviewedById, secretary.id);
      assert.deepEqual(body.completion.images, []);
      assert.equal((await review(secretary.token)).status, 409);
    });
  }

  it("continua aceitando fotos opcionais do executor e rejeita mais de cinco", async () => {
    for (const count of [1, 5, 6]) {
      const request = await demand("IN_PROGRESS");
      await prisma.serviceRequestExecutor.create({ data: { serviceRequestId: request.id, executorId: executor.id, assignedById: secretary.id } });
      const result = await api(`/service-requests/${request.id}/complete`, executor.token, "PATCH", proof({}, count));
      assert.equal(result.status, count > 5 ? 400 : 200, JSON.stringify(result.body));
      if (count <= 5) {
        assert.equal(result.body.completion.images.length, count);
        assert.equal(result.body.completion.status, "PENDING");
      } else {
        assert.equal(await prisma.serviceRequestCompletion.count({ where: { serviceRequestId: request.id } }), 0);
      }
    }
  });
});
