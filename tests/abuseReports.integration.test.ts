import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import jwt from "jsonwebtoken";
import { UserRole } from "@prisma/client";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/lib/prisma";
import { createServiceRequestWithMetadata } from "../src/services/serviceRequestService";

test("Admin pode revogar uma suspensão sem apagar a decisão ou liberar outras suspensões ativas", async (t) => {
  const key = randomUUID().slice(0, 8);
  const cities: string[] = [];
  const departments: string[] = [];
  const users: string[] = [];
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      const inCities = { municipalityId: { in: cities } };
      await prisma.notification.deleteMany({ where: inCities });
      await prisma.serviceRequestHistory.deleteMany({ where: { serviceRequest: inCities } });
      await prisma.serviceRequest.deleteMany({ where: inCities });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      await prisma.department.deleteMany({ where: { id: { in: departments } } });
      await prisma.municipality.deleteMany({ where: { id: { in: cities } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const city = await prisma.municipality.create({ data: { name: `Cidade ${key}`, state: "GO" } });
  cities.push(city.id);
  const otherCity = await prisma.municipality.create({ data: { name: `Outra ${key}`, state: "GO" } });
  cities.push(otherCity.id);
  for (const name of ["Departamento A", "Departamento B"]) {
    departments.push((await prisma.department.create({ data: { name, municipalityId: city.id } })).id);
  }

  async function actor(role: UserRole, municipalityId?: string, departmentId?: string) {
    const { id } = await prisma.user.create({ data: {
      name: role, role, municipalityId, departmentId,
      email: `${randomUUID()}@test.local`, emailVerifiedAt: new Date(),
    } });
    users.push(id);
    const token = jwt.sign({ id, role, sessionVersion: 0 }, env.JWT_SECRET, {
      algorithm: "HS256", subject: id, issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: "1h",
    });
    return { id, token };
  }

  async function api(path: string, token: string, body?: object) {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  }

  const admin = await actor("ADMIN");
  const citizen = await actor("CITIZEN");
  const manager = await actor("MANAGER", city.id);
  const otherManager = await actor("MANAGER", otherCity.id);
  const secretary = await actor("DEPARTMENT_MANAGER", city.id, departments[0]);
  const otherSecretary = await actor("DEPARTMENT_MANAGER", city.id, departments[1]);
  const data = {
    citizenId: citizen.id, clientRequestId: randomUUID(), city: city.name, state: "GO",
    description: "Iluminação apagada em rua de teste", district: "Centro",
    street: "Rua de teste", latitude: -16, longitude: -49,
    categoryId: "OTHER", imageUrls: [],
  };
  const { serviceRequest } = await createServiceRequestWithMetadata(data);
  assert.ok(serviceRequest);
  await prisma.serviceRequest.update({ where: { id: serviceRequest.id }, data: { departmentId: departments[0] } });
  const reportPath = `/service-requests/${serviceRequest.id}/abuse-reports`;
  const report = { reason: "SPAM", note: "Há indícios de repetição intencional." };
  assert.equal((await api(reportPath, citizen.token, report)).status, 403);
  assert.equal((await api(reportPath, otherManager.token, report)).status, 404);
  assert.equal((await api(reportPath, otherSecretary.token, report)).status, 404);
  assert.equal((await api(reportPath, manager.token, report)).status, 201);
  assert.equal((await api(reportPath, manager.token, report)).status, 409);
  assert.equal((await api(reportPath, secretary.token, report)).status, 201);
  assert.equal((await api("/abuse-reports", manager.token)).status, 403);
  const queue = await api("/abuse-reports", admin.token);
  assert.equal(queue.status, 200);
  const { items } = queue.body;
  assert.equal(items.length, 2);
  const dismissPath = `/abuse-reports/${items[0].id}/review`;
  const dismiss = { action: "DISMISS", note: "Os indícios não foram confirmados." };
  assert.equal((await api(dismissPath, secretary.token, dismiss)).status, 403);
  assert.equal((await api(dismissPath, admin.token, dismiss)).status, 200);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: citizen.id } })).requestSuspendedUntil, null);

  const suspendPath = `/abuse-reports/${items[1].id}/review`;
  const suspension = { action: "SUSPEND", days: 1, note: "O abuso foi confirmado na revisão." };
  assert.equal((await api(suspendPath, admin.token, suspension)).status, 200);
  assert.equal((await api(suspendPath, admin.token, suspension)).status, 409);
  const reviewed = await api("/abuse-reports?status=REVIEWED", admin.token);
  assert.deepEqual(reviewed.body.items.map((item: { status: string }) => item.status).sort(), ["DISMISSED", "SUSPENDED"]);
  assert.equal((await api("/service-requests/my", citizen.token)).status, 200);
  assert.equal((await createServiceRequestWithMetadata(data)).created, false);
  const next = { ...data, clientRequestId: randomUUID() };
  await assert.rejects(createServiceRequestWithMetadata(next), { statusCode: 403, message: /^Novos envios estão suspensos até/ });
  assert.equal(await prisma.serviceRequest.count({ where: { citizenId: citizen.id } }), 1);

  const revoke = { note: "A suspensão foi aplicada por engano." };
  const revokePath = (id: string) => `/abuse-reports/${id}/revoke-suspension`;
  assert.equal((await api(revokePath(items[0].id), admin.token, revoke)).status, 409);
  assert.equal((await api(revokePath(items[1].id), manager.token, revoke)).status, 403);
  assert.equal((await api(revokePath(items[1].id), admin.token, { note: "" })).status, 400);

  const anotherManager = await actor("MANAGER", city.id);
  assert.equal((await api(reportPath, anotherManager.token, report)).status, 201);
  const pending = (await api("/abuse-reports", admin.token)).body.items[0];
  assert.equal((await api(`/abuse-reports/${pending.id}/review`, admin.token, { ...suspension, days: 7 })).status, 200);
  const stillSuspended = await api(revokePath(pending.id), admin.token, revoke);
  assert.equal(stillSuspended.status, 200);
  assert.equal(
    stillSuspended.body.remainingUntil,
    reviewed.body.items.find((item: { id: string }) => item.id === items[1].id).suspensionUntil,
  );
  await assert.rejects(createServiceRequestWithMetadata(next), { statusCode: 403 });

  const responses = await Promise.all([
    api(revokePath(items[1].id), admin.token, revoke),
    api(revokePath(items[1].id), admin.token, revoke),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(responses.find(({ status }) => status === 200)?.body.remainingUntil, null);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: citizen.id } })).requestSuspendedUntil, null);
  const audit = (await api("/abuse-reports?status=REVIEWED", admin.token)).body.items
    .find((item: { id: string }) => item.id === items[1].id);
  assert.equal(audit.decisionNote, suspension.note);
  assert.equal(audit.revocationNote, revoke.note);
  assert.equal(audit.revokedBy.name, "ADMIN");
  assert.ok(audit.revokedAt);
  assert.equal((await createServiceRequestWithMetadata(next)).created, true);
});
