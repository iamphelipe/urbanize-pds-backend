import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import jwt from "jsonwebtoken";
import { ServiceRequestStatus, UserRole } from "@prisma/client";

import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { generateAccessToken } from "../src/services/authService";
import {
  createRefreshToken,
  revokeRefreshToken,
} from "../src/services/refreshTokenService";
import { hashPassword } from "../src/utils/hash";

interface ApiResult {
  httpStatus: number;
  body: any;
}

let server: Server | undefined;
let baseUrl = "";

let adminToken = "";
let managerAToken = "";
let managerBToken = "";
let departmentManagerToken = "";
let executorToken = "";
let citizenAToken = "";
let citizenBToken = "";
let staleCitizenToken = "";
let staleAdminToken = "";

let adminId = "";
let citizenAId = "";
let citizenBId = "";
let municipalityAId = "";
let municipalityBId = "";
let departmentAId = "";
let serviceRequestAId = "";

const password = "VisitanteSeguro@123";
const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function api(
  path: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}${path}`, options);
  const body = await response.json().catch(() => ({}));

  return {
    httpStatus: response.status,
    body,
  };
}

function authHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
  };
}

function jsonOptions(
  method: "POST" | "PATCH",
  token: string,
  body?: unknown,
): RequestInit {
  return {
    method,
    headers: {
      ...authHeaders(token),
      "Content-Type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  };
}

function bufferToArrayBuffer(content: Buffer) {
  return content.buffer.slice(
    content.byteOffset,
    content.byteOffset + content.byteLength,
  ) as ArrayBuffer;
}

function serviceRequestForm() {
  const formData = new FormData();
  formData.append("categoryId", "OTHER");

  formData.append("description", "Solicitação anônima deve ser bloqueada");
  formData.append("latitude", "-16.6869");
  formData.append("longitude", "-49.2648");
  formData.append("street", "Rua Visitante");
  formData.append("district", "Centro");
  formData.append("city", "Município Visitor A");
  formData.append("state", "GO");
  formData.append(
    "images",
    new Blob([bufferToArrayBuffer(validPng)], { type: "image/png" }),
    "foto.png",
  );

  return formData;
}

async function createUser(input: {
  name: string;
  email: string;
  cpf: string;
  role: UserRole;
  municipalityId?: string;
  departmentId?: string;
}) {
  const user = await prisma.user.create({
    data: {
      ...input,
      password: await hashPassword(password),
      isActive: true,
      emailVerifiedAt: input.role === UserRole.CITIZEN ? new Date() : null,
    },
  });

  return {
    user,
    token: generateAccessToken(user),
  };
}

function unsignedJwt(payload: Record<string, unknown>) {
  const header = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" }),
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");

  return `${header}.${body}.`;
}

before(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => {
      resolve(candidate);
    });

    candidate.once("error", reject);
  });

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;

  const [municipalityA, municipalityB] = await Promise.all([
    prisma.municipality.create({
      data: { name: "Município Visitor A", state: "GO" },
    }),
    prisma.municipality.create({
      data: { name: "Município Visitor B", state: "SP" },
    }),
  ]);

  municipalityAId = municipalityA.id;
  municipalityBId = municipalityB.id;

  const [departmentA, departmentB] = await Promise.all([
    prisma.department.create({
      data: { name: "Secretaria Visitor A", municipalityId: municipalityAId },
    }),
    prisma.department.create({
      data: { name: "Secretaria Visitor B", municipalityId: municipalityBId },
    }),
  ]);

  departmentAId = departmentA.id;

  await prisma.municipalityRegion.create({
    data: {
      name: "Distrito Visitor",
      normalizedName: "distrito visitor",
      type: "DISTRICT",
      municipalityId: municipalityAId,
    },
  });

  const [admin, managerA, managerB, departmentManager, executor, citizenA, citizenB] =
    await Promise.all([
      createUser({
        name: "Admin Visitor",
        email: "admin.visitor.security@test.local",
        cpf: "99000000001",
        role: UserRole.ADMIN,
      }),
      createUser({
        name: "Gestor Visitor A",
        email: "manager.a.visitor.security@test.local",
        cpf: "99000000002",
        role: UserRole.MANAGER,
        municipalityId: municipalityAId,
      }),
      createUser({
        name: "Gestor Visitor B",
        email: "manager.b.visitor.security@test.local",
        cpf: "99000000003",
        role: UserRole.MANAGER,
        municipalityId: municipalityBId,
      }),
      createUser({
        name: "Responsável Visitor",
        email: "department.visitor.security@test.local",
        cpf: "99000000004",
        role: UserRole.DEPARTMENT_MANAGER,
        municipalityId: municipalityAId,
        departmentId: departmentA.id,
      }),
      createUser({
        name: "Executor Visitor",
        email: "executor.visitor.security@test.local",
        cpf: "99000000005",
        role: UserRole.EXECUTOR,
        municipalityId: municipalityAId,
        departmentId: departmentA.id,
      }),
      createUser({
        name: "Cidadão Visitor A",
        email: "citizen.a.visitor.security@test.local",
        cpf: "99000000006",
        role: UserRole.CITIZEN,
      }),
      createUser({
        name: "Cidadão Visitor B",
        email: "citizen.b.visitor.security@test.local",
        cpf: "99000000007",
        role: UserRole.CITIZEN,
      }),
    ]);

  adminId = admin.user.id;
  citizenAId = citizenA.user.id;
  citizenBId = citizenB.user.id;

  adminToken = admin.token;
  managerAToken = managerA.token;
  managerBToken = managerB.token;
  departmentManagerToken = departmentManager.token;
  executorToken = executor.token;
  citizenAToken = citizenA.token;
  citizenBToken = citizenB.token;
  staleCitizenToken = citizenA.token;
  staleAdminToken = admin.token;

  const serviceRequest = await prisma.serviceRequest.create({
    data: {
      description: "Solicitação privada para auditoria de visitante",
      latitude: -16.6869,
      longitude: -49.2648,
      street: "Rua Privada",
      district: "Centro",
      city: "municipio visitor a",
      state: "GO",
      status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      citizenId: citizenAId,
      municipalityId: municipalityAId,
      departmentId: departmentA.id,
      executors: {
        create: {
          executorId: executor.user.id,
          assignedById: departmentManager.user.id,
        },
      },
    },
  });

  serviceRequestAId = serviceRequest.id;

  await prisma.serviceRequest.create({
    data: {
      description: "Solicitação privada de outro município",
      latitude: -23.5505,
      longitude: -46.6333,
      street: "Rua Privada B",
      district: "Centro",
      city: "municipio visitor b",
      state: "SP",
      status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      citizenId: citizenBId,
      municipalityId: municipalityBId,
      departmentId: departmentB.id,
    },
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await prisma.$disconnect();
});

describe("fronteira segura para navegação visitante", () => {
  it("permite somente endpoints explicitamente públicos sem token", async () => {
    const health = await api("/health");
    assert.equal(health.httpStatus, 200);

    const root = await api("/api/");
    assert.equal(root.httpStatus, 200);

    const availability = await api(
      "/api/municipalities/availability?city=Município%20Visitor%20A&state=GO",
    );
    assert.equal(availability.httpStatus, 200);
    assert.equal(availability.body.available, true);
    assert.deepEqual(Object.keys(availability.body.municipality).sort(), [
      "id",
      "name",
      "state",
      "status",
    ]);

    const regions = await api(
      "/api/municipality-regions/available?city=Município%20Visitor%20A&state=GO",
    );
    assert.equal(regions.httpStatus, 200);
    assert.equal(regions.body.available, true);
  });

  it("mantém endpoints privados em 401 para visitante sem token", async () => {
    const privateRequests: Array<[string, RequestInit | undefined]> = [
      ["/api/service-requests/my", undefined],
      ["/api/service-requests/executor/my", undefined],
      ["/api/service-requests", undefined],
      ["/api/dashboard/department/stats", undefined],
      ["/api/admin", undefined],
      ["/uploads/foto.png", undefined],
      [
        "/api/service-requests",
        {
          method: "POST",
          body: serviceRequestForm(),
        },
      ],
    ];

    for (const [path, options] of privateRequests) {
      const result = await api(path, options ?? {});

      assert.equal(
        result.httpStatus,
        401,
        `${path} deveria exigir autenticação`,
      );
    }
  });

  it("rejeita JWT malformado, adulterado, expirado e com algoritmo inválido", async () => {
    const validToken = citizenAToken;
    const tamperedToken = `${validToken.slice(0, -1)}${
      validToken.endsWith("a") ? "b" : "a"
    }`;
    const expiredToken = jwt.sign(
      {
        id: citizenAId,
        role: UserRole.CITIZEN,
        sessionVersion: 0,
      },
      env.JWT_SECRET,
      {
        algorithm: "HS256",
        expiresIn: "-1s",
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        subject: citizenAId,
      },
    );
    const noneToken = unsignedJwt({
      id: citizenAId,
      sub: citizenAId,
      role: UserRole.CITIZEN,
      sessionVersion: 0,
      iss: env.JWT_ISSUER,
      aud: env.JWT_AUDIENCE,
      exp: Math.floor(Date.now() / 1000) + 60,
    });

    for (const token of [
      "jwt-malformado",
      tamperedToken,
      expiredToken,
      noneToken,
    ]) {
      const result = await api("/api/me", {
        headers: authHeaders(token),
      });

      assert.equal(result.httpStatus, 401, JSON.stringify(result.body));
    }
  });

  it("aplica role, ownership e tenant server-side", async () => {
    const ownResource = await api(`/api/service-requests/${serviceRequestAId}`, {
      headers: authHeaders(citizenAToken),
    });
    assert.equal(ownResource.httpStatus, 200, JSON.stringify(ownResource.body));

    const otherCitizen = await api(`/api/service-requests/${serviceRequestAId}`, {
      headers: authHeaders(citizenBToken),
    });
    assert.equal(otherCitizen.httpStatus, 403, JSON.stringify(otherCitizen.body));

    const citizenAdmin = await api("/api/admin", {
      headers: authHeaders(citizenAToken),
    });
    assert.equal(citizenAdmin.httpStatus, 403);

    const citizenManager = await api("/api/dashboard/manager/stats", {
      headers: authHeaders(citizenAToken),
    });
    assert.equal(citizenManager.httpStatus, 403);

    const crossTenant = await api(`/api/service-requests/${serviceRequestAId}`, {
      headers: authHeaders(managerBToken),
    });
    assert.equal(crossTenant.httpStatus, 403);

    const sameTenantManager = await api(
      `/api/service-requests/${serviceRequestAId}`,
      {
        headers: authHeaders(managerAToken),
      },
    );
    assert.equal(sameTenantManager.httpStatus, 200);

    const departmentManager = await api(
      `/api/service-requests/${serviceRequestAId}`,
      {
        headers: authHeaders(departmentManagerToken),
      },
    );
    assert.equal(departmentManager.httpStatus, 200);

    const executor = await api(`/api/service-requests/${serviceRequestAId}`, {
      headers: authHeaders(executorToken),
    });
    assert.equal(executor.httpStatus, 200);
  });

  it("ignora payloads forjados de identidade e privilégio", async () => {
    const profileAttempt = await api(
      "/api/me",
      jsonOptions("PATCH", citizenAToken, {
        name: "Cidadão Ainda Sem Privilégio",
        role: "ADMIN",
        isActive: false,
        municipalityId: municipalityBId,
        userId: adminId,
      }),
    );

    assert.equal(profileAttempt.httpStatus, 400);

    const citizenAfterProfileAttempt = await prisma.user.findUniqueOrThrow({
      where: { id: citizenAId },
      select: {
        role: true,
        isActive: true,
        municipalityId: true,
      },
    });

    assert.equal(citizenAfterProfileAttempt.role, UserRole.CITIZEN);
    assert.equal(citizenAfterProfileAttempt.isActive, true);
    assert.equal(citizenAfterProfileAttempt.municipalityId, null);

    const forbiddenStatusChange = await api(
      `/api/service-requests/${serviceRequestAId}/status`,
      jsonOptions("PATCH", citizenAToken, {
        status: ServiceRequestStatus.CANCELED,
        role: "ADMIN",
        userId: adminId,
        municipalityId: municipalityAId,
      }),
    );

    assert.equal(forbiddenStatusChange.httpStatus, 403);
  });

  it("rejeita refresh revogado, sessionVersion antiga e sessão invalidada", async () => {
    const refreshToken = await createRefreshToken(citizenAId);
    await revokeRefreshToken(refreshToken);

    const revokedRefresh = await api("/api/auth/mobile/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refreshToken }),
    });

    assert.equal(revokedRefresh.httpStatus, 401);

    await prisma.user.update({
      where: { id: citizenAId },
      data: { sessionVersion: { increment: 1 } },
    });

    const staleCitizen = await api("/api/me", {
      headers: authHeaders(staleCitizenToken),
    });

    assert.equal(staleCitizen.httpStatus, 401);

    await prisma.user.update({
      where: { id: adminId },
      data: { sessionVersion: { increment: 1 } },
    });

    const staleAdmin = await api("/api/admin", {
      headers: authHeaders(staleAdminToken),
    });

    assert.equal(staleAdmin.httpStatus, 401);
  });
});
