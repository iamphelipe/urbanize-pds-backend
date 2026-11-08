import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { pendingServiceRequestStatuses } from "../constants/serviceRequestStatuses";
import { AppError } from "../errors/AppError";
import { reportPeriod } from "../validators/managementReportValidator";
import type {
  ManagementReport,
  ReportFilters,
  ReportOptions,
} from "../types/managementReports";

export function requireReportMunicipality(user: {
  role: string;
  municipalityId?: string;
}) {
  if (user.role !== "MANAGER" || !user.municipalityId)
    throw new AppError(
      403,
      "Relatórios disponíveis apenas para gestores municipais",
    );
  return user.municipalityId;
}

export async function getReportOptions(
  municipalityId: string,
): Promise<ReportOptions> {
  const [departments, categories, regions, districts] =
    await prisma.$transaction([
      prisma.department.findMany({
        where: { municipalityId },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      prisma.serviceCategory.findMany({
        where: { municipalityId },
        select: { id: true, name: true, departmentId: true },
        orderBy: { name: "asc" },
      }),
      prisma.municipalityRegion.findMany({
        where: { municipalityId },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      prisma.serviceRequest.groupBy({
        by: ["district"],
        where: { municipalityId, district: { not: "" } },
        orderBy: { district: "asc" },
      }),
    ]);
  return {
    departments,
    categories,
    regions,
    districts: districts.map(({ district }) => ({ name: district })),
  };
}

export async function validateReportScope(
  municipalityId: string,
  filters: ReportFilters,
) {
  const checks = await Promise.all([
    filters.departmentId
      ? prisma.department.count({
          where: { id: filters.departmentId, municipalityId },
        })
      : 1,
    filters.categoryId
      ? prisma.serviceCategory.count({
          where: {
            id: filters.categoryId,
            municipalityId,
            ...(filters.departmentId
              ? { departmentId: filters.departmentId }
              : {}),
          },
        })
      : 1,
    filters.regionId
      ? prisma.municipalityRegion.count({
          where: { id: filters.regionId, municipalityId },
        })
      : 1,
  ]);
  if (checks.some((count) => count !== 1))
    throw new AppError(
      400,
      "Filtro indisponível neste município ou secretaria",
    );
}

export async function getManagementReport(
  municipalityId: string,
  filters: ReportFilters,
): Promise<ManagementReport> {
  const period = reportPeriod(filters);
  await validateReportScope(municipalityId, filters);
  const constraints: Prisma.Sql[] = [
    Prisma.sql`r."municipalityId" = ${municipalityId}`,
  ];
  if (filters.departmentId)
    constraints.push(Prisma.sql`r."departmentId" = ${filters.departmentId}`);
  if (filters.categoryId)
    constraints.push(Prisma.sql`r."categoryId" = ${filters.categoryId}`);
  if (filters.status)
    constraints.push(Prisma.sql`r.status::text = ${filters.status}`);
  if (filters.priority)
    constraints.push(Prisma.sql`r.priority::text = ${filters.priority}`);
  if (filters.regionId)
    constraints.push(
      Prisma.sql`r."municipalityRegionId" = ${filters.regionId}`,
    );
  if (filters.district)
    constraints.push(Prisma.sql`r.district = ${filters.district}`);

  // One SQL snapshot; PostgreSQL performs all counts, percentiles and grouping.
  // Related tables only enter through tenant-scoped service requests, with tenant checks on labels/users.
  const pendingStatuses = Prisma.join(pendingServiceRequestStatuses);
  const query = Prisma.sql`
    WITH scoped AS MATERIALIZED (
      SELECT r.id, r."categoryId", r."categoryName", r.status, r.priority, r."createdAt",
        r."departmentId", r."municipalityRegionId", r.district, r."completedValidatedAt",
        r."secretaryExecutionStartedAt",
        COALESCE(d.name, 'Sem secretaria') AS department,
        COALESCE(g.name, NULLIF(BTRIM(r.district), ''), 'Localidade não informada') AS region
      FROM "ServiceRequest" r
      LEFT JOIN "Department" d ON d.id = r."departmentId" AND d."municipalityId" = ${municipalityId}
      LEFT JOIN "MunicipalityRegion" g ON g.id = r."municipalityRegionId" AND g."municipalityId" = ${municipalityId}
      WHERE ${Prisma.join(constraints, " AND ")}
    ), latest_completion AS (
      SELECT DISTINCT ON (c."serviceRequestId") c."serviceRequestId", c."executorId", c.origin,
        c."createdAt" AS submitted_at, COALESCE(c."performedAt", c."createdAt") AS executed_at,
        c."reviewedAt" AS approved_at
      FROM service_request_completions c JOIN scoped s ON s.id = c."serviceRequestId"
      WHERE s.status = 'COMPLETED' AND c.status = 'APPROVED'
      ORDER BY c."serviceRequestId", c."attemptNumber" DESC
    ), history_dates AS (
      SELECT h."serviceRequestId", MAX(h."createdAt") FILTER (WHERE h."newStatus" = 'COMPLETED') AS completed_at,
        MAX(h."createdAt") FILTER (WHERE h."newStatus" = 'IN_PROGRESS' AND h."createdAt" <= c.executed_at) AS started_at
      FROM service_request_histories h JOIN scoped s ON s.id = h."serviceRequestId"
      LEFT JOIN latest_completion c ON c."serviceRequestId" = s.id
      WHERE s.status = 'COMPLETED' AND h."newStatus" IN ('COMPLETED', 'IN_PROGRESS')
        AND h."oldStatus" IS DISTINCT FROM h."newStatus"
      GROUP BY h."serviceRequestId"
    ), facts AS MATERIALIZED (
      SELECT s.*, CASE WHEN s.status = 'COMPLETED' THEN COALESCE(s."completedValidatedAt", c.approved_at, h.completed_at) END AS completed_at,
        c."executorId" AS author_id, c.origin, c.submitted_at, c.executed_at,
        CASE WHEN c.executed_at >= COALESCE(s."secretaryExecutionStartedAt", h.started_at)
          THEN EXTRACT(EPOCH FROM (c.executed_at - COALESCE(s."secretaryExecutionStartedAt", h.started_at))) / 3600 END AS execution_hours,
        CASE WHEN c.origin = 'EXECUTOR' AND COALESCE(s."completedValidatedAt", c.approved_at, h.completed_at) >= c.submitted_at
          THEN EXTRACT(EPOCH FROM (COALESCE(s."completedValidatedAt", c.approved_at, h.completed_at) - c.submitted_at)) / 3600 END AS validation_hours
      FROM scoped s LEFT JOIN latest_completion c ON c."serviceRequestId" = s.id
      LEFT JOIN history_dates h ON h."serviceRequestId" = s.id
    ), cohort AS MATERIALIZED (
      SELECT *, CASE WHEN "createdAt" >= ${period.start} THEN 'current' ELSE 'previous' END AS bucket
      FROM facts WHERE "createdAt" >= ${period.previousStart} AND "createdAt" < ${period.end}
    ), closed AS MATERIALIZED (
      SELECT *, CASE WHEN completed_at >= ${period.start} THEN 'current' ELSE 'previous' END AS bucket,
        CASE WHEN completed_at >= "createdAt" THEN EXTRACT(EPOCH FROM (completed_at - "createdAt")) / 3600 END AS hours
      FROM facts WHERE completed_at >= ${period.previousStart} AND completed_at < ${period.end}
    ), summaries AS (
      SELECT b.bucket, COUNT(c.id)::int AS received,
        COUNT(c.id) FILTER (WHERE c.status = 'COMPLETED')::int AS completed,
        COUNT(c.id) FILTER (WHERE c.status = 'IN_PROGRESS')::int AS "inProgress",
        COUNT(c.id) FILTER (WHERE c.status::text IN (${pendingStatuses}))::int AS pending,
        COUNT(c.id) FILTER (WHERE c.status = 'WAITING_DEPARTMENT_VALIDATION')::int AS "awaitingValidation",
        COUNT(c.id) FILTER (WHERE c.status = 'CANCELED')::int AS canceled,
        COUNT(c.id) FILTER (WHERE c.status NOT IN ('COMPLETED','CANCELED'))::int AS open,
        COALESCE(ROUND(100.0 * COUNT(c.id) FILTER (WHERE c.status = 'COMPLETED') / NULLIF(COUNT(c.id),0),2),0) AS "resolutionRate",
        (SELECT COUNT(*)::int FROM closed x WHERE x.bucket = b.bucket) AS "completedInPeriod"
      FROM (VALUES ('current'), ('previous')) b(bucket) LEFT JOIN cohort c ON c.bucket = b.bucket GROUP BY b.bucket
    ), department_counts AS (
      SELECT "departmentId" AS id, department AS name, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
        COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS "inProgress",
        COUNT(*) FILTER (WHERE status::text IN (${pendingStatuses}))::int AS pending,
        COUNT(*) FILTER (WHERE status = 'WAITING_DEPARTMENT_VALIDATION')::int AS "awaitingValidation",
        COUNT(*) FILTER (WHERE status NOT IN ('COMPLETED','CANCELED'))::int AS open,
        ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'COMPLETED') / COUNT(*),2) AS "resolutionRate"
      FROM cohort WHERE bucket = 'current' GROUP BY "departmentId", department
    ), department_timing AS (
      SELECT "departmentId" AS id, department AS name, ROUND(AVG(hours),2) AS "averageHours", COUNT(hours)::int AS "durationSamples"
      FROM closed WHERE bucket = 'current' GROUP BY "departmentId", department
    ), departments AS (
      SELECT COALESCE(a.id,t.id) AS id, COALESCE(a.name,t.name) AS name,
        COALESCE(a.total,0) AS total, COALESCE(a.completed,0) AS completed, COALESCE(a."inProgress",0) AS "inProgress",
        COALESCE(a.pending,0) AS pending, COALESCE(a."awaitingValidation",0) AS "awaitingValidation", COALESCE(a.open,0) AS open,
        COALESCE(a."resolutionRate",0) AS "resolutionRate", t."averageHours", COALESCE(t."durationSamples",0) AS "durationSamples"
      FROM department_counts a FULL JOIN department_timing t ON COALESCE(a.id, '') = COALESCE(t.id, '')
    ), category_counts AS (
      SELECT "categoryId" AS id, "categoryName" AS name,
        COUNT(*) FILTER (WHERE bucket = 'current')::int AS total,
        COUNT(*) FILTER (WHERE bucket = 'previous')::int AS "previousTotal"
      FROM cohort GROUP BY "categoryId", "categoryName"
    ), categories AS (
      SELECT *, COALESCE(ROUND(100.0 * total / NULLIF((SELECT received FROM summaries WHERE bucket = 'current'),0),2),0) AS share,
        CASE WHEN "previousTotal" > 0 THEN ROUND(100.0 * (total - "previousTotal") / "previousTotal",2) END AS growth
      FROM category_counts
    ), region_categories AS (
      SELECT "municipalityRegionId" AS id, region AS name, "categoryName" AS category, COUNT(*)::int AS total
      FROM cohort WHERE bucket = 'current' GROUP BY "municipalityRegionId", region, "categoryName"
    ), regions AS (
      SELECT id, name, SUM(total)::int AS total,
        JSONB_AGG(JSONB_BUILD_OBJECT('name', category, 'total', total) ORDER BY total DESC, category) AS categories
      FROM region_categories GROUP BY id, name
    ), assignments AS MATERIALIZED (
      SELECT a."executorId", c.*, u.name AS executor_name, COALESCE(d.name, 'Sem secretaria') AS executor_department
      FROM "ServiceRequestExecutor" a JOIN cohort c ON c.id = a."serviceRequestId" AND c.bucket = 'current'
      JOIN "User" u ON u.id = a."executorId" AND u."municipalityId" = ${municipalityId} AND u.role = 'EXECUTOR'
      LEFT JOIN "Department" d ON d.id = u."departmentId" AND d."municipalityId" = ${municipalityId}
    ), assignment_sizes AS (
      SELECT id, COUNT(*) AS total FROM assignments GROUP BY id
    ), executors AS (
      SELECT a."executorId" AS id, a.executor_name AS name, a.executor_department AS department,
        COUNT(*)::int AS assigned, COUNT(*) FILTER (WHERE a.status = 'COMPLETED')::int AS completed,
        COUNT(*) FILTER (WHERE a.status = 'IN_PROGRESS')::int AS "inProgress",
        COUNT(*) FILTER (WHERE a.author_id = a."executorId" AND a.origin = 'EXECUTOR')::int AS submitted,
        ROUND(AVG(a.execution_hours) FILTER (WHERE a.author_id = a."executorId" AND a.origin = 'EXECUTOR' AND z.total = 1),2) AS "averageExecutionHours",
        COUNT(a.execution_hours) FILTER (WHERE a.author_id = a."executorId" AND a.origin = 'EXECUTOR' AND z.total = 1)::int AS "executionSamples"
      FROM assignments a JOIN assignment_sizes z ON z.id = a.id GROUP BY a."executorId", a.executor_name, a.executor_department
    ), month_events AS (
      SELECT TO_CHAR(((CASE WHEN bucket = 'previous' THEN "createdAt" + ${period.days} * INTERVAL '1 day' ELSE "createdAt" END) AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo','YYYY-MM') AS month,
        bucket, COUNT(*)::int AS received, 0 AS completed FROM cohort GROUP BY 1, bucket
      UNION ALL
      SELECT TO_CHAR(((CASE WHEN bucket = 'previous' THEN completed_at + ${period.days} * INTERVAL '1 day' ELSE completed_at END) AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo','YYYY-MM'), bucket, 0, COUNT(*)::int
      FROM closed GROUP BY 1, bucket
    ), months AS (
      SELECT TO_CHAR(m,'YYYY-MM') AS month FROM GENERATE_SERIES(
        DATE_TRUNC('month', ${period.start}::timestamptz AT TIME ZONE 'America/Sao_Paulo'),
        DATE_TRUNC('month', (${period.end}::timestamptz - INTERVAL '1 millisecond') AT TIME ZONE 'America/Sao_Paulo'),
        INTERVAL '1 month') m
    ), monthly AS (
      SELECT m.month, COALESCE(SUM(e.received) FILTER (WHERE e.bucket = 'current'),0)::int AS received,
        COALESCE(SUM(e.completed) FILTER (WHERE e.bucket = 'current'),0)::int AS completed,
        COALESCE(SUM(e.received) FILTER (WHERE e.bucket = 'previous'),0)::int AS "previousReceived",
        COALESCE(SUM(e.completed) FILTER (WHERE e.bucket = 'previous'),0)::int AS "previousCompleted"
      FROM months m LEFT JOIN month_events e ON e.month = m.month GROUP BY m.month
    ), open_requests AS (
      SELECT id, "categoryName" AS category, department, region, status, priority,
        TO_CHAR("createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        FLOOR(EXTRACT(EPOCH FROM (${new Date()}::timestamp - "createdAt")) / 86400)::int AS "ageDays"
      FROM cohort WHERE bucket = 'current' AND status NOT IN ('COMPLETED','CANCELED')
    )
    SELECT JSONB_BUILD_OBJECT(
      'municipality', (SELECT JSONB_BUILD_OBJECT('name',name,'state',state) FROM "Municipality" WHERE id = ${municipalityId}),
      'summary', (SELECT TO_JSONB(s) - 'bucket' FROM summaries s WHERE bucket = 'current'),
      'previous', (SELECT TO_JSONB(s) - 'bucket' FROM summaries s WHERE bucket = 'previous'),
      'statuses', COALESCE((SELECT JSONB_AGG(t ORDER BY status) FROM (SELECT status,COUNT(*) FILTER (WHERE bucket = 'current')::int AS total, COUNT(*) FILTER (WHERE bucket = 'previous')::int AS "previousTotal" FROM cohort GROUP BY status) t),'[]'::jsonb),
      'departments', COALESCE((SELECT JSONB_AGG(t ORDER BY total DESC,name) FROM departments t),'[]'::jsonb),
      'categories', COALESCE((SELECT JSONB_AGG(t ORDER BY total DESC,name) FROM categories t),'[]'::jsonb),
      'regions', COALESCE((SELECT JSONB_AGG(t ORDER BY total DESC,name) FROM regions t),'[]'::jsonb),
      'executors', COALESCE((SELECT JSONB_AGG(t ORDER BY assigned DESC,name) FROM executors t),'[]'::jsonb),
      'monthly', COALESCE((SELECT JSONB_AGG(t ORDER BY month) FROM monthly t),'[]'::jsonb),
      'timing', JSONB_BUILD_OBJECT(
        'averageHours',(SELECT ROUND(AVG(hours),2) FROM closed WHERE bucket = 'current'),
        'medianHours',(SELECT ROUND((PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY hours))::numeric,2) FROM closed WHERE bucket = 'current'),
        'completionSamples',(SELECT COUNT(hours)::int FROM closed WHERE bucket = 'current'),
        'missingCompletionDates',(SELECT COUNT(*)::int FROM cohort WHERE bucket = 'current' AND status = 'COMPLETED' AND completed_at IS NULL),
        'averageExecutionHours',(SELECT ROUND(AVG(execution_hours),2) FROM closed WHERE bucket = 'current'),
        'executionSamples',(SELECT COUNT(execution_hours)::int FROM closed WHERE bucket = 'current'),
        'averageValidationHours',(SELECT ROUND(AVG(validation_hours),2) FROM closed WHERE bucket = 'current'),
        'validationSamples',(SELECT COUNT(validation_hours)::int FROM closed WHERE bucket = 'current'),
        'previousAverageHours',(SELECT ROUND(AVG(hours),2) FROM closed WHERE bucket = 'previous'),
        'previousMedianHours',(SELECT ROUND((PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY hours))::numeric,2) FROM closed WHERE bucket = 'previous')),
      'oldestOpen',COALESCE((SELECT JSONB_AGG(t) FROM (SELECT * FROM open_requests ORDER BY "createdAt",id LIMIT 25) t),'[]'::jsonb),
      'priorities',COALESCE((SELECT JSONB_AGG(t ORDER BY priority) FROM (SELECT priority,COUNT(*)::int AS total FROM open_requests GROUP BY priority) t),'[]'::jsonb),
      'urgentOpen',COALESCE((SELECT JSONB_AGG(t) FROM (SELECT * FROM open_requests WHERE priority IN ('HIGH','URGENT') ORDER BY CASE WHEN priority = 'URGENT' THEN 0 ELSE 1 END,"createdAt",id LIMIT 25) t),'[]'::jsonb),
      'urgentOpenTotal',(SELECT COUNT(*)::int FROM open_requests WHERE priority IN ('HIGH','URGENT'))
    ) AS report
  `;
  const rows = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '15000ms'`;
      return tx.$queryRaw<
        {
          report: Omit<ManagementReport, "filters" | "generatedAt" | "period">;
        }[]
      >(query);
    },
    { maxWait: 5000, timeout: 20000 },
  );
  if (!rows[0]?.report?.municipality)
    throw new AppError(403, "Município indisponível");
  return {
    ...rows[0].report,
    filters,
    generatedAt: new Date().toISOString(),
    period: {
      start: period.start.toISOString(),
      endExclusive: period.end.toISOString(),
      previousStart: period.previousStart.toISOString(),
      previousEndExclusive: period.start.toISOString(),
      timezone: "America/Sao_Paulo",
    },
  };
}
