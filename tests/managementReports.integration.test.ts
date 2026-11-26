import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import jwt from "jsonwebtoken";
import ExcelJS from "exceljs";
import { ServiceRequestStatus, UserRole } from "@prisma/client";
import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import { env } from "../src/config/env";
import {
  reportPeriod,
  managementReportQuery,
} from "../src/validators/managementReportValidator";
import {
  getManagementReport,
  requireReportMunicipality,
} from "../src/services/managementReportService";
import {
  exportReportPdf,
  exportReportExcel,
  reportTitles,
} from "../src/services/managementReportExportService";
import { getReportOptions } from "../src/services/managementReportService";
import {
  swaggerSpec,
  validateOpenApiSpec,
  findOpenApiPathCollisions,
} from "../src/config/swagger";

const filters = { startDate: "2026-10-01", endDate: "2026-10-03" };
let municipalityA = "",
  municipalityB = "",
  departmentA = "",
  departmentB = "",
  categoryA = "",
  categoryB = "",
  regionA = "",
  regionB = "";
let executor = "",
  executor2 = "",
  secretaryId = "",
  manager = "",
  managerToken = "",
  foreignToken = "",
  completedId = "";
const ids: string[] = [];
const tokens: Record<string, string> = {};
let server: Server;
let baseUrl = "";
function token(id: string, role: string) {
  return jwt.sign({ id, role, sessionVersion: 0 }, env.JWT_SECRET, {
    algorithm: "HS256",
    subject: id,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    expiresIn: "1h",
  });
}
async function request(path: string, auth = managerToken) {
  return fetch(`${baseUrl}/api/reports/management${path}`, {
    headers: auth ? { Authorization: `Bearer ${auth}` } : {},
  });
}
const query = new URLSearchParams(filters).toString();
async function createRequest(
  status: ServiceRequestStatus,
  createdAt = new Date("2026-10-01T05:00:00Z"),
  municipalityId = municipalityA,
  extras: Record<string, unknown> = {},
) {
  const r = await prisma.serviceRequest.create({
    data: {
      description: "Fixture isolada de relatórios",
      street: "Rua de teste",
      district: "São José & Centro",
      city: "Município teste",
      state: "TO",
      latitude: -10,
      longitude: -48,
      municipalityId,
      departmentId:
        municipalityId === municipalityA ? departmentA : departmentB,
      categoryId: municipalityId === municipalityA ? categoryA : categoryB,
      categoryName:
        municipalityId === municipalityA
          ? "Iluminação pública"
          : "Categoria exclusiva B",
      municipalityRegionId:
        municipalityId === municipalityA ? regionA : regionB,
      status,
      createdAt,
      ...extras,
    },
  });
  ids.push(r.id);
  return r;
}
before(async () => {
  municipalityA = (
    await prisma.municipality.create({
      data: { name: `Reports A ${randomUUID()}`, state: "TO" },
    })
  ).id;
  municipalityB = (
    await prisma.municipality.create({
      data: { name: `Reports B ${randomUUID()}`, state: "GO" },
    })
  ).id;
  departmentA = (
    await prisma.department.create({
      data: { name: "Secretaria A", municipalityId: municipalityA },
    })
  ).id;
  departmentB = (
    await prisma.department.create({
      data: { name: "Secretaria exclusiva B", municipalityId: municipalityB },
    })
  ).id;
  categoryA = (
    await prisma.serviceCategory.create({
      data: {
        name: "Iluminação pública",
        normalizedName: "iluminacao-publica",
        municipalityId: municipalityA,
        departmentId: departmentA,
      },
    })
  ).id;
  categoryB = (
    await prisma.serviceCategory.create({
      data: {
        name: "Categoria exclusiva B",
        normalizedName: "exclusiva-b",
        municipalityId: municipalityB,
        departmentId: departmentB,
      },
    })
  ).id;
  regionA = (
    await prisma.municipalityRegion.create({
      data: {
        name: "Sede A",
        normalizedName: "sede-a",
        type: "SEAT",
        municipalityId: municipalityA,
      },
    })
  ).id;
  regionB = (
    await prisma.municipalityRegion.create({
      data: {
        name: "Região exclusiva B",
        normalizedName: "regiao-b",
        type: "DISTRICT",
        municipalityId: municipalityB,
      },
    })
  ).id;
  for (const role of Object.values(UserRole)) {
    const u = await prisma.user.create({
      data: {
        name: `Fixture ${role}`,
        email: `${randomUUID()}@reports.example`,
        role,
        municipalityId: role === "ADMIN" ? null : municipalityA,
        departmentId:
          role === "EXECUTOR" || role === "DEPARTMENT_MANAGER"
            ? departmentA
            : null,
      },
    });
    tokens[role] = token(u.id, role);
    if (role === "MANAGER") manager = u.id;
    if (role === "EXECUTOR") executor = u.id;
    if (role === "DEPARTMENT_MANAGER") secretaryId = u.id;
  }
  managerToken = tokens.MANAGER;
  const foreign = await prisma.user.create({
    data: {
      name: "Manager B",
      email: `${randomUUID()}@reports.example`,
      role: "MANAGER",
      municipalityId: municipalityB,
    },
  });
  foreignToken = token(foreign.id, "MANAGER");
  executor2 = (
    await prisma.user.create({
      data: {
        name: "Executor 2",
        email: `${randomUUID()}@reports.example`,
        role: "EXECUTOR",
        municipalityId: municipalityA,
        departmentId: departmentA,
      },
    })
  ).id;
  for (const status of Object.values(ServiceRequestStatus)) {
    const r = await createRequest(
      status,
      new Date("2026-10-01T05:00:00Z"),
      municipalityA,
      { priority: status === "IN_PROGRESS" ? "URGENT" : "NORMAL" },
    );
    if (status === "COMPLETED") {
      completedId = r.id;
      await prisma.serviceRequest.update({
        where: { id: r.id },
        data: { completedValidatedAt: new Date("2026-10-02T05:00:00Z") },
      });
      await prisma.serviceRequestCompletion.create({
        data: {
          serviceRequestId: r.id,
          executorId: executor,
          status: "APPROVED",
          reviewedAt: new Date("2026-10-02T05:00:00Z"),
          createdAt: new Date("2026-10-01T11:00:00Z"),
        },
      });
      await prisma.serviceRequestHistory.createMany({
        data: [
          {
            serviceRequestId: r.id,
            oldStatus: "TEAM_ASSIGNED",
            newStatus: "IN_PROGRESS",
            createdAt: new Date("2026-10-01T07:00:00Z"),
          },
          {
            serviceRequestId: r.id,
            oldStatus: "IN_PROGRESS",
            newStatus: "IN_PROGRESS",
            createdAt: new Date("2026-10-01T09:00:00Z"),
          },
          {
            serviceRequestId: r.id,
            oldStatus: "WAITING_DEPARTMENT_VALIDATION",
            newStatus: "COMPLETED",
            createdAt: new Date("2026-10-02T05:00:00Z"),
          },
        ],
      });
    }
    if (["COMPLETED", "IN_PROGRESS", "TEAM_ASSIGNED"].includes(status))
      await prisma.serviceRequestExecutor.create({
        data: {
          serviceRequestId: r.id,
          executorId: executor,
          assignedById: manager,
        },
      });
  }
  const secretary = await createRequest(
    "COMPLETED",
    new Date("2026-10-01T05:00:00Z"),
    municipalityA,
    {
      secretaryExecutorId: secretaryId,
      secretaryExecutionStartedAt: new Date("2026-10-01T09:00:00Z"),
      completedValidatedAt: new Date("2026-10-03T05:00:00Z"),
    },
  );
  await prisma.serviceRequestCompletion.create({
    data: {
      serviceRequestId: secretary.id,
      executorId: secretaryId,
      submittedById: secretaryId,
      responsibleSecretaryId: secretaryId,
      executionSnapshot: {
        declaredBy: {
          id: secretaryId,
          role: "DEPARTMENT_MANAGER",
          name: "Secretário de testes",
        },
        secretaryExecuted: true,
        thirdParty: null,
        assignedExecutors: [],
      },
      origin: "SECRETARY",
      approvalMethod: "SECRETARY_DECLARATION",
      status: "APPROVED",
      performedAt: new Date("2026-10-02T09:00:00Z"),
      reviewedAt: new Date("2026-10-03T05:00:00Z"),
      createdAt: new Date("2026-10-03T05:00:00Z"),
    },
  });
  await prisma.serviceRequestHistory.createMany({
    data: [
      {
        serviceRequestId: secretary.id,
        oldStatus: "IN_PROGRESS",
        newStatus: "COMPLETED",
        createdAt: new Date("2026-10-03T05:00:00Z"),
      },
      {
        serviceRequestId: secretary.id,
        oldStatus: "COMPLETED",
        newStatus: "COMPLETED",
        createdAt: new Date("2026-10-03T06:00:00Z"),
      },
    ],
  });
  await createRequest("COMPLETED"); // no fabricated final date
  const ancient = await createRequest(
    "COMPLETED",
    new Date("2026-09-01T05:00:00Z"),
  );
  await prisma.serviceRequestHistory.create({
    data: {
      serviceRequestId: ancient.id,
      oldStatus: "IN_PROGRESS",
      newStatus: "COMPLETED",
      createdAt: new Date("2026-10-02T05:00:00Z"),
    },
  });
  const previous = await createRequest(
    "COMPLETED",
    new Date("2026-09-29T05:00:00Z"),
    municipalityA,
    { completedValidatedAt: new Date("2026-09-30T05:00:00Z") },
  );
  await createRequest(
    "RECEIVED",
    new Date("2026-10-04T02:59:59.999Z"),
    municipalityA,
    { priority: "HIGH" },
  );
  await createRequest("RECEIVED", new Date("2026-10-04T03:00:00Z"));
  await createRequest("RECEIVED", new Date("2026-10-01T02:59:59.999Z"));
  await createRequest("RECEIVED", new Date("2026-09-28T03:00:00Z"));
  await createRequest(
    "COMPLETED",
    new Date("2026-10-01T05:00:00Z"),
    municipalityB,
    { completedValidatedAt: new Date("2026-10-02T05:00:00Z") },
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  await prisma.serviceRequestHistory.deleteMany({
    where: { serviceRequestId: { in: ids } },
  });
  await prisma.serviceRequestExecutor.deleteMany({
    where: { serviceRequestId: { in: ids } },
  });
  await prisma.serviceRequestCompletion.deleteMany({
    where: { serviceRequestId: { in: ids } },
  });
  await prisma.serviceRequest.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({
    where: {
      OR: [
        { municipalityId: { in: [municipalityA, municipalityB] } },
        { email: { endsWith: "@reports.example" } },
      ],
    },
  });
  await prisma.serviceCategory.deleteMany({
    where: { municipalityId: { in: [municipalityA, municipalityB] } },
  });
  await prisma.municipalityRegion.deleteMany({
    where: { municipalityId: { in: [municipalityA, municipalityB] } },
  });
  await prisma.department.deleteMany({
    where: { municipalityId: { in: [municipalityA, municipalityB] } },
  });
  await prisma.municipality.deleteMany({
    where: { id: { in: [municipalityA, municipalityB] } },
  });
  await prisma.$disconnect();
});
test("manager-only permissions protect reports, options and both exports", async () => {
  for (const suffix of [
    `?${query}`,
    "/options",
    `/export/pdf?${query}&report=overview`,
    `/export/xlsx?${query}&report=overview`,
  ]) {
    assert.equal((await request(suffix, "")).status, 401);
    for (const role of ["ADMIN", "DEPARTMENT_MANAGER", "EXECUTOR", "CITIZEN"])
      assert.equal((await request(suffix, tokens[role])).status, 403);
  }
  assert.throws(() => requireReportMunicipality({ role: "MANAGER" }), {
    statusCode: 403,
  });
});

test("dashboard, fila e relatório contam as mesmas pendências na mesma população", async () => {
  const headers = { Authorization: `Bearer ${managerToken}` };
  const [dashboard, queue, report] = await Promise.all([
    fetch(`${baseUrl}/api/dashboard/manager/stats`, { headers }),
    fetch(`${baseUrl}/api/service-requests?status=PENDING&limit=100`, { headers }),
    request("?startDate=2026-09-28&endDate=2026-10-04"),
  ]);
  for (const response of [dashboard, queue, report]) {
    assert.equal(response.status, 200, await response.clone().text());
  }

  const stats = await dashboard.json();
  const list = await queue.json();
  const reportData = await report.json();
  const allStatuses = Object.values(ServiceRequestStatus);
  const breakdown = new Map<ServiceRequestStatus, number>(
    stats.statusBreakdown.map(({ status, total }: { status: ServiceRequestStatus; total: number }) => [status, total]),
  );
  assert.equal(stats.statusBreakdown.length, allStatuses.length);
  assert.deepEqual([...breakdown.keys()].sort(), [...allStatuses].sort());
  assert.equal(breakdown.get("FORWARDED_TO_DEPARTMENT"), 1);
  assert.equal([...breakdown.values()].reduce((sum, total) => sum + total, 0), stats.totalRequests);
  assert.equal(stats.receivedRequests, 5);
  assert.equal(stats.pendingRequests, 10);
  assert.equal(list.meta.total, stats.pendingRequests);
  assert.equal(reportData.summary.pending, stats.pendingRequests);
  const statuses = new Set(list.data.map((row: { status: string }) => row.status));
  for (const status of ["FORWARDED_TO_DEPARTMENT", "TEAM_ASSIGNED", "ASSIGNED_TO_EXECUTOR"]) {
    assert.equal(statuses.has(status), true);
  }
  for (const status of ["IN_PROGRESS", "WAITING_DEPARTMENT_VALIDATION", "COMPLETED", "CANCELED"]) {
    assert.equal(statuses.has(status), false);
  }
});

test("fila combina filtros antes da paginação e mantém o escopo municipal", async () => {
  const headers = { Authorization: `Bearer ${managerToken}` };
  const filters = new URLSearchParams({
    status: "FORWARDED_TO_DEPARTMENT", categoryId: categoryA, priority: "NORMAL",
    district: "são josé", search: "relatórios", limit: "1",
  });
  const list = () => fetch(`${baseUrl}/api/service-requests?${filters}`, { headers });

  const match = await list();
  assert.equal(match.status, 200, await match.clone().text());
  const { data, meta } = await match.json();
  assert.equal(meta.total, 1);
  assert.equal(data.length, 1);
  assert.equal(data[0].status, "FORWARDED_TO_DEPARTMENT");
  assert.equal(data[0].municipalityId, municipalityA);

  for (const [key, value] of [
    ["priority", "HIGH"], ["district", "Bairro inexistente"], ["search", "Não corresponde"],
  ]) {
    const original = filters.get(key)!;
    filters.set(key, value);
    assert.equal((await (await list()).json()).meta.total, 0);
    filters.set(key, original);
  }
  filters.set("categoryId", categoryB);
  filters.delete("status");
  assert.equal((await (await list()).json()).meta.total, 0);
  filters.set("priority", "INVALIDA");
  assert.equal((await list()).status, 400);
});

test("all ten statuses, cohort resolution and completed events have distinct correct denominators", async () => {
  const response = await request(`?${query}`);
  assert.equal(response.status, 200, await response.clone().text());
  const r = await response.json();
  assert.deepEqual(r.summary, {
    received: 13,
    completed: 3,
    inProgress: 1,
    pending: 7,
    awaitingValidation: 1,
    canceled: 1,
    open: 9,
    resolutionRate: 23.08,
    completedInPeriod: 3,
  });
  assert.equal(r.previous.received, 3);
  assert.equal(r.previous.completedInPeriod, 1);
  assert.equal(
    r.statuses.reduce((sum: number, x: { total: number }) => sum + x.total, 0),
    13,
  );
  assert.equal(
    r.statuses.reduce(
      (sum: number, x: { previousTotal: number }) => sum + x.previousTotal,
      0,
    ),
    3,
  );
  assert.equal(r.timing.averageHours, 272);
  assert.equal(r.timing.medianHours, 48);
  assert.equal(r.timing.completionSamples, 3);
  assert.equal(r.timing.averageExecutionHours, 14);
  assert.equal(r.timing.executionSamples, 2);
  assert.equal(r.timing.averageValidationHours, 18);
  assert.equal(r.timing.validationSamples, 1);
  assert.equal(r.timing.missingCompletionDates, 1);
  assert.equal(r.urgentOpenTotal, 2);
  assert.equal(r.oldestOpen.length, 9);
  assert.equal(r.monthly[0].received, 13);
  assert.equal(r.monthly[0].completed, 3);
  assert.equal(r.monthly[0].previousReceived, 3);
  assert.equal(r.monthly[0].previousCompleted, 1);
  assert.equal(r.executors[0].assigned, 3);
  assert.equal(r.executors[0].completed, 1);
  assert.equal(r.executors[0].executionSamples, 1);
  assert.equal(r.executors[0].averageExecutionHours, 4);
  assert.equal(r.regions[0].categories[0].total, 13);
});
test("tenant data never enters labels, options, aggregates or exported bytes", async () => {
  const r = await getManagementReport(municipalityA, filters);
  const text = JSON.stringify(r);
  for (const forbidden of [
    "exclusiva B",
    municipalityB,
    departmentB,
    categoryB,
    regionB,
    "citizenId",
    "description",
    "email",
    "cpf",
    "phone",
  ])
    assert.equal(text.includes(forbidden), false);
  const options = await getReportOptions(municipalityA);
  assert.equal(options.departments.length, 1);
  assert.equal(options.categories.length, 1);
  assert.equal(options.regions.length, 1);
  const foreign = await (await request(`?${query}`, foreignToken)).json();
  assert.equal(foreign.summary.received, 1);
  assert.equal(foreign.summary.completedInPeriod, 1);
  for (const [key, value] of [
    ["departmentId", departmentB],
    ["categoryId", categoryB],
    ["regionId", regionB],
    ["municipalityId", municipalityB],
  ])
    assert.equal((await request(`?${query}&${key}=${value}`)).status, 400);
});
test("global filters consistently change counts, timing, geography and backlog", async () => {
  const params = `${query}&departmentId=${departmentA}&categoryId=${categoryA}&regionId=${regionA}&district=${encodeURIComponent("São José & Centro")}&priority=URGENT&status=IN_PROGRESS`;
  const r = await (await request(`?${params}`)).json();
  assert.equal(r.summary.received, 1);
  assert.equal(r.summary.completedInPeriod, 0);
  assert.equal(r.departments[0].inProgress, 1);
  assert.equal(r.timing.averageHours, null);
  assert.equal(r.regions[0].total, 1);
  assert.equal(r.urgentOpenTotal, 1);
  assert.equal(r.executors[0].assigned, 1);
  const empty = await getManagementReport(municipalityA, {
    ...filters,
    district: "Nenhum bairro com esse nome",
  });
  assert.equal(empty.summary.received, 0);
  assert.equal(empty.summary.resolutionRate, 0);
  assert.equal(empty.timing.averageHours, null);
  assert.equal(empty.monthly[0].received, 0);
  assert.deepEqual(empty.departments, []);
});
test("invalid ranges, enums, UUIDs, injection and unsupported formats are rejected", async () => {
  for (const suffix of [
    "startDate=2026-02-30&endDate=2026-03-01",
    "startDate=2026-10-03&endDate=2026-10-01",
    "startDate=2025-01-01&endDate=2026-10-03",
    `${query}&priority=INVALID`,
    `${query}&status=INVALID`,
    `${query}&categoryId=x`,
    `${query}&departmentId=${encodeURIComponent("' OR 1=1 --")}`,
    `${query}&extra=1`,
  ])
    assert.equal((await request(`?${suffix}`)).status, 400);
  assert.equal(
    (await request(`/export/csv?${query}&report=overview`)).status,
    400,
  );
  assert.equal(
    (await request(`/export/pdf?${query}&report=invalid`)).status,
    400,
  );
  assert.equal(
    (await request(`/export/pdf?${query}&report=overview&regionId=${regionB}`))
      .status,
    400,
  );
  assert.throws(
    () =>
      reportPeriod(
        { ...filters, endDate: "2026-10-14" },
        new Date("2026-10-13T19:00:00Z"),
      ),
    { statusCode: 400 },
  );
  assert.equal(reportPeriod(filters).days, 3);
  assert.equal(
    managementReportQuery.safeParse({ ...filters, startDate: "2026-02-29" })
      .success,
    false,
  );
});
test("collaborative work never produces a false individual execution average", async () => {
  const a = await prisma.serviceRequestExecutor.create({
    data: {
      serviceRequestId: completedId,
      executorId: executor2,
      assignedById: manager,
    },
  });
  try {
    const r = await getManagementReport(municipalityA, filters);
    assert.equal(
      r.executors.find((x) => x.id === executor)?.averageExecutionHours,
      null,
    );
    assert.equal(
      r.executors.find((x) => x.id === executor)?.executionSamples,
      0,
    );
    assert.equal(r.executors.find((x) => x.id === executor2)?.completed, 1);
  } finally {
    await prisma.serviceRequestExecutor.delete({ where: { id: a.id } });
  }
});
test("both HTTP exports have correct types and Excel round-trips numeric/date/filter data", async () => {
  const pdf = await request(`/export/pdf?${query}&report=overview`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.headers.get("x-content-type-options"), "nosniff");
  assert.match(pdf.headers.get("content-disposition") ?? "", /^attachment;/);
  assert.match(pdf.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    "%PDF-",
  );
  const excel = await request(`/export/xlsx?${query}&report=overview`);
  assert.equal(excel.status, 200);
  assert.equal(
    excel.headers.get("content-type"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  assert.equal(excel.headers.get("x-content-type-options"), "nosniff");
  assert.match(excel.headers.get("content-disposition") ?? "", /^attachment;/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await excel.arrayBuffer());
  assert.equal(book.worksheets[1].getCell("B2").value, 13);
  assert.equal(book.worksheets[0].getCell("B3").value instanceof Date, true);
  assert.ok(
    book.worksheets[0]
      .getRows(1, book.worksheets[0].rowCount)
      ?.some((row) =>
        JSON.stringify(row.values).includes("01/10/2026 a 03/10/2026"),
      ),
  );
  assert.equal(book.worksheets[1].views[0].state, "frozen");
});
test("all eight PDF and Excel exports, empty data and large-table pagination are valid", async () => {
  const r = await getManagementReport(municipalityA, filters);
  const options = await getReportOptions(municipalityA);
  const artifacts = process.env.REPORT_QA_OUTPUT;
  if (artifacts) await mkdir(artifacts, { recursive: true });
  for (const kind of Object.keys(reportTitles) as Array<
    keyof typeof reportTitles
  >) {
    const pdf = await exportReportPdf(r, options, kind);
    const xlsx = await exportReportExcel(r, options, kind);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.equal(xlsx.subarray(0, 2).toString(), "PK");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx as any);
    assert.ok(book.worksheets.length >= 2);
    if (artifacts) {
      await writeFile(`${artifacts}/${kind}.pdf`, pdf);
      await writeFile(`${artifacts}/${kind}.xlsx`, xlsx);
    }
  }
  const empty = await getManagementReport(municipalityA, {
    ...filters,
    district: "Nenhum bairro com esse nome",
  });
  assert.ok((await exportReportPdf(empty, options, "timing")).length > 1000);
  assert.ok(
    (await exportReportExcel(empty, options, "overview")).length > 1000,
  );
  const large = {
    ...r,
    categories: Array.from({ length: 120 }, (_, i) => ({
      ...r.categories[0],
      id: randomUUID(),
      name: `Categoria de teste com texto comprido e acentuação ${i + 1}`,
    })),
  };
  const pdf = await exportReportPdf(large, options, "categories");
  assert.ok(
    (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length > 3,
  );
  if (artifacts) await writeFile(`${artifacts}/pagination.pdf`, pdf);
});
test("new endpoints are present in a valid collision-free Swagger contract", () => {
  assert.equal(validateOpenApiSpec(swaggerSpec), true);
  assert.deepEqual(findOpenApiPathCollisions(), []);
  assert.ok((swaggerSpec as any).paths["/reports/management/export/{format}"]);
});
