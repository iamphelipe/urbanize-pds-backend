import { ServiceRequestPriority, ServiceRequestStatus } from "@prisma/client";
import { reportTitles } from "../services/managementReportExportService";
const parameters = [
  {
    name: "startDate",
    required: true,
    schema: { type: "string", format: "date" },
    description:
      "Primeiro dia inclusivo em America/Sao_Paulo. Desde 2020. Intervalo máximo de 366 dias.",
  },
  {
    name: "endDate",
    required: true,
    schema: { type: "string", format: "date" },
    description:
      "Último dia inclusivo, até hoje. Período anterior possui a mesma duração.",
  },
  ...["departmentId", "categoryId", "regionId"].map((name) => ({
    name,
    required: false,
    schema: { type: "string", format: "uuid" },
    description: "Identificador validado no município autenticado",
  })),
  {
    name: "status",
    required: false,
    schema: { type: "string", enum: Object.values(ServiceRequestStatus) },
    description: "Status atual da solicitação",
  },
  {
    name: "priority",
    required: false,
    schema: { type: "string", enum: Object.values(ServiceRequestPriority) },
  },
  {
    name: "district",
    required: false,
    schema: { type: "string", maxLength: 160 },
    description: "Bairro registrado na solicitação",
  },
].map((parameter) => ({ ...parameter, in: "query" }));
const errors = {
  "400": { description: "Período, filtros ou formato inválidos" },
  "401": { description: "Token ausente ou inválido" },
  "403": { description: "Perfil diferente de MANAGER ou sem município ativo" },
  "429": { description: "Limite de consultas/exportações excedido" },
};
export const managementReportOpenApi = {
  tags: [
    {
      name: "Relatórios gerenciais",
      description:
        "Exclusivo MANAGER; município derivado do token validado. Status atuais da coorte criada no período; conclusões e tempos usam data final de aprovação no período. Dados pessoais dos cidadãos são omitidos.",
    },
  ],
  paths: {
    "/reports/management": {
      get: {
        tags: ["Relatórios gerenciais"],
        summary: "Oito relatórios agregados do município autenticado",
        security: [{ bearerAuth: [] }],
        parameters,
        responses: {
          ...errors,
          "200": {
            description:
              "Indicadores, comparação, secretarias, categorias, regiões, tempos, executores, evolução e pendências",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ManagementReport" },
              },
            },
          },
        },
      },
    },
    "/reports/management/options": {
      get: {
        tags: ["Relatórios gerenciais"],
        summary:
          "Secretarias, categorias, regiões e bairros do município autenticado",
        security: [{ bearerAuth: [] }],
        responses: {
          ...errors,
          "200": {
            description:
              "Opções de filtros, incluindo cadastros inativos com valor histórico",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    departments: { type: "array", items: { type: "object" } },
                    categories: { type: "array", items: { type: "object" } },
                    regions: { type: "array", items: { type: "object" } },
                    districts: { type: "array", items: { type: "object" } },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/reports/management/export/{format}": {
      get: {
        tags: ["Relatórios gerenciais"],
        summary: "Exporta um relatório com os mesmos filtros e regras",
        security: [{ bearerAuth: [] }],
        parameters: [
          ...parameters,
          {
            name: "format",
            in: "path",
            required: true,
            schema: { type: "string", enum: ["pdf", "xlsx"] },
          },
          {
            name: "report",
            in: "query",
            required: true,
            schema: { type: "string", enum: Object.keys(reportTitles) },
          },
        ],
        responses: {
          ...errors,
          "422": { description: "Mais de 10.000 linhas; restrinja filtros" },
          "200": {
            description:
              "Arquivo profissional com filtros, município e data de emissão",
            content: {
              "application/pdf": {
                schema: { type: "string", format: "binary" },
              },
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
                { schema: { type: "string", format: "binary" } },
            },
          },
        },
      },
    },
  },
  schemas: {
    ManagementReport: {
      type: "object",
      required: [
        "municipality",
        "filters",
        "period",
        "generatedAt",
        "summary",
        "previous",
        "statuses",
        "departments",
        "categories",
        "regions",
        "timing",
        "executors",
        "monthly",
        "oldestOpen",
        "priorities",
        "urgentOpen",
        "urgentOpenTotal",
      ],
      properties: {
        municipality: {
          type: "object",
          properties: { name: { type: "string" }, state: { type: "string" } },
        },
        filters: { type: "object" },
        period: {
          type: "object",
          description:
            "Limites UTC com fim exclusivo, calendário America/Sao_Paulo",
        },
        generatedAt: { type: "string", format: "date-time" },
        summary: { $ref: "#/components/schemas/ManagementReportSummary" },
        previous: { $ref: "#/components/schemas/ManagementReportSummary" },
        ...Object.fromEntries(
          [
            "statuses",
            "departments",
            "categories",
            "regions",
            "executors",
            "monthly",
            "oldestOpen",
            "priorities",
            "urgentOpen",
          ].map((name) => [name, { type: "array", items: { type: "object" } }]),
        ),
        timing: {
          type: "object",
          description:
            "Horas; métricas sem amostra retornam null. Distingue execução, aprovação e validação manual.",
        },
        urgentOpenTotal: { type: "integer" },
      },
    },
    ManagementReportSummary: {
      type: "object",
      properties: Object.fromEntries(
        [
          "received",
          "completed",
          "inProgress",
          "pending",
          "awaitingValidation",
          "canceled",
          "open",
          "completedInPeriod",
          "resolutionRate",
        ].map((name) => [
          name,
          { type: name === "resolutionRate" ? "number" : "integer" },
        ]),
      ),
    },
  },
};
