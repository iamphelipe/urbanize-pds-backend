import { managementReportOpenApi } from "./managementReportOpenApi";
import { appleAuthOpenApi } from "./appleAuthOpenApi";
import swaggerJSDoc from "swagger-jsdoc";

import { env } from "./env";
import { coreOpenApi } from "./coreOpenApi";
import { citizenAccountDeletionOpenApi } from "./citizenAccountDeletionOpenApi";
import { departmentFlowOpenApi } from "./departmentFlowOpenApi";
import { notificationOpenApi } from "./notificationOpenApi";
import { pushTokenOpenApi } from "./pushTokenOpenApi";
import { supportOpenApi } from "./supportOpenApi";
import { secretaryExecutionOpenApi } from "./secretaryExecutionOpenApi";

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
]);

type OpenApiPathItem = Record<string, unknown>;
type OpenApiPathMap = Record<string, OpenApiPathItem>;
type OpenApiPathSource = {
  name: string;
  paths: OpenApiPathMap;
};

export type OpenApiPathCollision = {
  path: string;
  key: string;
  firstSource: string;
  nextSource: string;
};

const openApiPathSources: OpenApiPathSource[] = [
  { name: "managementReportOpenApi", paths: managementReportOpenApi.paths },
  { name: "secretaryExecutionOpenApi", paths: secretaryExecutionOpenApi.paths as OpenApiPathMap },
  { name: "appleAuthOpenApi", paths: appleAuthOpenApi.paths },
  {
    name: "coreOpenApi",
    paths: coreOpenApi.paths as OpenApiPathMap,
  },
  {
    name: "citizenAccountDeletionOpenApi",
    paths: citizenAccountDeletionOpenApi.paths as OpenApiPathMap,
  },
  {
    name: "departmentFlowOpenApi",
    paths: departmentFlowOpenApi.paths as OpenApiPathMap,
  },
  {
    name: "supportOpenApi",
    paths: supportOpenApi.paths as OpenApiPathMap,
  },
  {
    name: "notificationOpenApi",
    paths: notificationOpenApi.paths as OpenApiPathMap,
  },
  {
    name: "pushTokenOpenApi",
    paths: pushTokenOpenApi.paths as OpenApiPathMap,
  },
];

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([key, nestedValue]) =>
          `${JSON.stringify(key)}:${stableStringify(nestedValue)}`,
      )
      .join(",")}}`;
  }

  return JSON.stringify(value);
}

export function findOpenApiPathCollisions(
  sources: OpenApiPathSource[] = openApiPathSources,
) {
  const seen = new Map<
    string,
    { sourceName: string; value: unknown }
  >();
  const collisions: OpenApiPathCollision[] = [];

  for (const source of sources) {
    for (const [pathName, pathItem] of Object.entries(source.paths)) {
      for (const [key, value] of Object.entries(pathItem)) {
        const collisionKey = `${pathName} ${key}`;
        const previous = seen.get(collisionKey);

        if (!previous) {
          seen.set(collisionKey, {
            sourceName: source.name,
            value,
          });
          continue;
        }

        if (stableStringify(previous.value) !== stableStringify(value)) {
          collisions.push({
            path: pathName,
            key,
            firstSource: previous.sourceName,
            nextSource: source.name,
          });
        }
      }
    }
  }

  return collisions;
}

export function mergeOpenApiPaths(
  sources: OpenApiPathSource[] = openApiPathSources,
) {
  const collisions = findOpenApiPathCollisions(sources);

  if (collisions.length > 0) {
    const summary = collisions
      .map(
        (collision) =>
          `${collision.key.toUpperCase()} ${collision.path} (${collision.firstSource} x ${collision.nextSource})`,
      )
      .join(", ");

    throw new Error(`OpenAPI path merge collision: ${summary}`);
  }

  const merged: OpenApiPathMap = {};

  for (const source of sources) {
    for (const [pathName, pathItem] of Object.entries(source.paths)) {
      merged[pathName] ??= {};

      for (const [key, value] of Object.entries(pathItem)) {
        if (!(key in merged[pathName])) {
          merged[pathName][key] = value;
        }
      }
    }
  }

  return merged;
}

const mergedOpenApiPaths = mergeOpenApiPaths();

export const swaggerSpec = swaggerJSDoc({
  definition: {
    openapi: "3.0.0",

    info: {
      title: "Urbanize API",
      version: "1.2.0",
      description:
        "Contrato local do backend Urbanize para integração com o Painel Web e o aplicativo móvel, cobrindo autenticação, perfis, usuários, municípios, secretarias, solicitações, atendimento em tempo real, mídia protegida e endpoints operacionais documentados.",
    },

    servers: [
      {
        url: "http://localhost:3333/api",
      },
    ],

    tags: [
      ...managementReportOpenApi.tags,
      ...secretaryExecutionOpenApi.tags,
      ...coreOpenApi.tags,
      ...citizenAccountDeletionOpenApi.tags,
      ...departmentFlowOpenApi.tags,
      ...supportOpenApi.tags,
      ...notificationOpenApi.tags,
      ...pushTokenOpenApi.tags,
    ],

    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },

      schemas: {
        ...managementReportOpenApi.schemas,
        ...departmentFlowOpenApi.components.schemas,
        ...supportOpenApi.components.schemas,
        ...notificationOpenApi.components.schemas,
        ...pushTokenOpenApi.components.schemas,
      },
      responses: {
        ...departmentFlowOpenApi.components.responses,
      },
      parameters: {
        ...departmentFlowOpenApi.components.parameters,
        ...supportOpenApi.components.parameters,
        ...notificationOpenApi.components.parameters,
      },
    },

    paths: mergedOpenApiPaths,

    security: [
      {
        bearerAuth: [],
      },
    ],

    "x-websocket": supportOpenApi.websocket,
  },

  apis: ["./src/routes/*.ts"],
});

export function isSwaggerEnabled(
  nodeEnv = env.NODE_ENV,
  explicitValue = env.SWAGGER_ENABLED,
) {
  return explicitValue ?? nodeEnv !== "production";
}

const unsafeJsonPointerSegments = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);

function resolveJsonPointer(document: unknown, ref: string) {
  if (!ref.startsWith("#/")) {
    return false;
  }

  const segments = ref
    .slice(2)
    .split("/")
    .map((segment) =>
      segment.replace(/~1/g, "/").replace(/~0/g, "~"),
    );
  let current = document;

  for (const segment of segments) {
    if (
      !current ||
      typeof current !== "object" ||
      unsafeJsonPointerSegments.has(segment)
    ) {
      return false;
    }

    const descriptor = Object.getOwnPropertyDescriptor(
      current,
      segment,
    );

    if (!descriptor || !("value" in descriptor)) {
      return false;
    }

    current = descriptor.value;
  }

  return true;
}

function collectRefs(value: unknown, refs: string[] = []) {
  if (!value || typeof value !== "object") {
    return refs;
  }

  if (!Array.isArray(value) && typeof (value as { $ref?: unknown }).$ref === "string") {
    refs.push((value as { $ref: string }).$ref);
  }

  for (const nestedValue of Object.values(value)) {
    collectRefs(nestedValue, refs);
  }

  return refs;
}

export function validateOpenApiSpec(spec: unknown) {
  if (!spec || typeof spec !== "object") {
    return false;
  }

  const document = spec as {
    openapi?: unknown;
    info?: unknown;
    paths?: unknown;
  };

  if (
    typeof document.openapi !== "string" ||
    !document.openapi.startsWith("3.")
  ) {
    return false;
  }

  if (!document.info || typeof document.info !== "object") {
    return false;
  }

  if (!document.paths || typeof document.paths !== "object") {
    return false;
  }

  const pathsAreValid = Object.entries(document.paths).every(
    ([pathName, pathItem]) => {
      if (
        !pathName.startsWith("/") ||
        !pathItem ||
        typeof pathItem !== "object"
      ) {
        return false;
      }

      const methods = Object.entries(pathItem).filter(([key]) =>
        HTTP_METHODS.has(key),
      );

      return (
        methods.length > 0 &&
        methods.every(([, operation]) => {
          return (
            operation &&
            typeof operation === "object" &&
            "responses" in operation &&
            typeof (operation as { responses?: unknown }).responses ===
              "object"
          );
        })
      );
    },
  );

  if (!pathsAreValid) {
    return false;
  }

  const unresolvedRefs = collectRefs(spec).filter(
    (ref) => !resolveJsonPointer(spec, ref),
  );

  return unresolvedRefs.length === 0;
}
