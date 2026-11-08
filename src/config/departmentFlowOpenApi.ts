const bearerSecurity = [{ bearerAuth: [] }];

const commonErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "401": { $ref: "#/components/responses/Unauthorized" },
  "403": { $ref: "#/components/responses/Forbidden" },
  "404": { $ref: "#/components/responses/NotFound" },
  "500": { $ref: "#/components/responses/InternalServerError" },
};

const conflictError = {
  "409": { $ref: "#/components/responses/Conflict" },
};

const rateLimitError = {
  "429": { $ref: "#/components/responses/TooManyRequests" },
};

const adminActionErrors = {
  ...commonErrors,
  ...rateLimitError,
};

const concurrentErrors = {
  ...commonErrors,
  ...conflictError,
};

const concurrentAdminActionErrors = {
  ...commonErrors,
  ...conflictError,
  ...rateLimitError,
};

const jsonResponse = (
  schema: Record<string, unknown>,
  description = "Sucesso",
) => ({
  description,
  content: {
    "application/json": {
      schema,
    },
  },
});

const jsonRequest = (schema: Record<string, unknown>, required = true) => ({
  required,
  content: {
    "application/json": {
      schema,
    },
  },
});

export const departmentFlowOpenApi = {
  tags: [
    { name: "Perfil", description: "Perfil do usuário autenticado" },
    { name: "Dashboards", description: "Indicadores por perfil" },
    { name: "Secretarias", description: "Gestão municipal de secretarias" },
    { name: "Usuários operacionais", description: "Responsáveis e executores" },
    {
      name: "Fluxo de solicitações",
      description: "Encaminhamento, execução e validação",
    },
  ],

  components: {
    schemas: {
      UserRole: {
        type: "string",
        enum: ["CITIZEN", "MANAGER", "DEPARTMENT_MANAGER", "EXECUTOR", "ADMIN"],
      },
      ServiceRequestStatus: {
        type: "string",
        enum: [
          "RECEIVED",
          "IN_ANALYSIS",
          "FORWARDED_TO_DEPARTMENT",
          "TEAM_ASSIGNED",
          "ASSIGNED_TO_EXECUTOR",
          "IN_PROGRESS",
          "WAITING_DEPARTMENT_VALIDATION",
          "COMPLETED",
          "RETURNED",
          "CANCELED",
        ],
        description:
          "TEAM_ASSIGNED é mantido apenas para compatibilidade com dados legados.",
      },
      ServiceRequestPriority: {
        type: "string",
        enum: ["LOW", "NORMAL", "HIGH", "URGENT"],
      },
      ServiceRequestCompletionStatus: {
        type: "string",
        enum: ["PENDING", "APPROVED", "REJECTED"],
      },
      ServiceCategory: {
        type: "object",
        required: ["id", "name", "isActive"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string", minLength: 2, maxLength: 120 },
          description: { type: "string", maxLength: 500, nullable: true },
          isActive: { type: "boolean" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
      },
      DepartmentCategoryInput: {
        type: "object",
        required: ["name"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string", minLength: 2, maxLength: 120 },
          description: { type: "string", maxLength: 500, nullable: true },
        },
      },
      AvailableServiceCategory: {
        type: "object",
        required: [
          "id",
          "name",
          "description",
          "routesAutomatically",
          "department",
        ],
        description:
          "Categoria disponível para o cidadão. A opção Outros possui id nulo e exige triagem manual.",
        properties: {
          id: { type: "string", format: "uuid", nullable: true },
          name: { type: "string" },
          description: { type: "string", nullable: true },
          routesAutomatically: { type: "boolean" },
          department: {
            type: "object",
            nullable: true,
            required: ["id", "name"],
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
            },
            description:
              "Área responsável pela categoria. É nula somente na opção Outros.",
          },
        },
      },
      Error: {
        type: "object",
        required: ["message"],
        properties: {
          success: { type: "boolean", example: false },
          message: { type: "string" },
          errors: {
            type: "array",
            items: {
              type: "object",
              properties: {
                field: { type: "string" },
                message: { type: "string" },
              },
            },
          },
        },
      },
      Department: {
        type: "object",
        required: ["id", "name", "isActive", "municipalityId"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          description: { type: "string", nullable: true },
          isActive: { type: "boolean" },
          municipalityId: { type: "string", format: "uuid" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          serviceCategories: {
            type: "array",
            items: {
              $ref: "#/components/schemas/ServiceCategory",
            },
          },
        },
      },
      UserSummary: {
        type: "object",
        required: ["id", "name", "email", "role", "isActive"],
        properties: {
          id: { type: "string", format: "uuid" },
          name: { type: "string" },
          email: { type: "string", format: "email" },
          role: { $ref: "#/components/schemas/UserRole" },
          isActive: { type: "boolean" },
          municipalityId: { type: "string", format: "uuid", nullable: true },
          departmentId: { type: "string", format: "uuid", nullable: true },
          department: {
            allOf: [{ $ref: "#/components/schemas/Department" }],
            nullable: true,
          },
        },
      },
      ServiceRequestSummary: {
        type: "object",
        required: [
          "id",
          "description",
          "status",
          "categoryId",
          "categoryName",
          "priority",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          description: { type: "string" },
          status: { $ref: "#/components/schemas/ServiceRequestStatus" },
          categoryId: { type: "string", format: "uuid", nullable: true },
          categoryName: { type: "string" },
          priority: { $ref: "#/components/schemas/ServiceRequestPriority" },
          street: { type: "string" },
          district: { type: "string" },
          city: { type: "string" },
          departmentId: { type: "string", format: "uuid", nullable: true },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
        additionalProperties: true,
      },
      CitizenServiceRequestImage: {
        type: "object",
        required: ["id", "imageUrl", "createdAt"],
        additionalProperties: false,
        properties: {
          id: { type: "string", format: "uuid" },
          imageUrl: {
            type: "string",
            pattern: "^/uploads/",
          },
          createdAt: {
            type: "string",
            format: "date-time",
          },
        },
      },
      CitizenServiceRequest: {
        type: "object",
        required: [
          "id",
          "description",
          "latitude",
          "longitude",
          "street",
          "district",
          "complement",
          "city",
          "state",
          "zipCode",
          "status",
          "categoryId",
          "categoryName",
          "createdAt",
          "updatedAt",
          "images",
        ],
        additionalProperties: false,
        properties: {
          id: { type: "string", format: "uuid" },
          description: { type: "string" },
          latitude: {
            oneOf: [
              { type: "number" },
              {
                type: "string",
                pattern: "^-?\\d+(?:\\.\\d+)?$",
              },
            ],
          },
          longitude: {
            oneOf: [
              { type: "number" },
              {
                type: "string",
                pattern: "^-?\\d+(?:\\.\\d+)?$",
              },
            ],
          },
          street: { type: "string" },
          district: { type: "string" },
          complement: {
            type: "string",
            nullable: true,
          },
          city: { type: "string" },
          state: { type: "string" },
          zipCode: {
            type: "string",
            nullable: true,
          },
          status: {
            $ref: "#/components/schemas/ServiceRequestStatus",
          },
          categoryId: { type: "string", format: "uuid", nullable: true },
          categoryName: { type: "string" },
          createdAt: {
            type: "string",
            format: "date-time",
          },
          updatedAt: {
            type: "string",
            format: "date-time",
          },
          images: {
            type: "array",
            items: {
              $ref: "#/components/schemas/CitizenServiceRequestImage",
            },
          },
        },
      },
      CitizenServiceRequestPage: {
        type: "object",
        required: ["data", "meta"],
        additionalProperties: false,
        properties: {
          data: {
            type: "array",
            items: {
              $ref: "#/components/schemas/CitizenServiceRequest",
            },
          },
          meta: {
            type: "object",
            required: ["page", "limit", "total", "totalPages"],
            additionalProperties: false,
            properties: {
              page: { type: "integer", minimum: 1 },
              limit: { type: "integer", minimum: 1 },
              total: { type: "integer", minimum: 0 },
              totalPages: {
                type: "integer",
                minimum: 0,
              },
            },
          },
        },
      },
      CitizenServiceRequestHistoryItem: {
        type: "object",
        required: ["id", "oldStatus", "newStatus", "description", "createdAt"],
        additionalProperties: false,
        properties: {
          id: { type: "string", format: "uuid" },
          oldStatus: {
            allOf: [
              {
                $ref: "#/components/schemas/ServiceRequestStatus",
              },
            ],
            nullable: true,
          },
          newStatus: {
            $ref: "#/components/schemas/ServiceRequestStatus",
          },
          description: { type: "string" },
          createdAt: {
            type: "string",
            format: "date-time",
          },
        },
      },
      PaginatedResult: {
        type: "object",
        properties: {
          data: { type: "array", items: {} },
          meta: {
            type: "object",
            properties: {
              page: { type: "integer", minimum: 1 },
              limit: { type: "integer", minimum: 1 },
              total: { type: "integer", minimum: 0 },
              totalPages: { type: "integer", minimum: 0 },
            },
          },
        },
      },
      DepartmentDashboardStats: {
        type: "object",
        required: [
          "department",
          "totalRequests",
          "forwardedToDepartment",
          "assignedToExecutor",
          "inProgress",
          "waitingDepartmentValidation",
          "completed",
          "canceled",
          "activeExecutors",
          "latestRequests",
        ],
        properties: {
          department: { $ref: "#/components/schemas/Department" },
          totalRequests: { type: "integer", minimum: 0 },
          forwardedToDepartment: { type: "integer", minimum: 0 },
          assignedToExecutor: { type: "integer", minimum: 0 },
          inProgress: { type: "integer", minimum: 0 },
          waitingDepartmentValidation: { type: "integer", minimum: 0 },
          completed: { type: "integer", minimum: 0 },
          canceled: { type: "integer", minimum: 0 },
          activeExecutors: { type: "integer", minimum: 0 },
          latestRequests: {
            type: "array",
            items: { $ref: "#/components/schemas/ServiceRequestSummary" },
          },
        },
      },
      ExecutorDashboardStats: {
        type: "object",
        properties: {
          totalAssigned: { type: "integer", minimum: 0 },
          assignedToExecutor: { type: "integer", minimum: 0 },
          teamAssigned: {
            type: "integer",
            minimum: 0,
            deprecated: true,
            description: "Alias temporário de assignedToExecutor.",
          },
          inProgress: { type: "integer", minimum: 0 },
          completed: { type: "integer", minimum: 0 },
          latestRequests: {
            type: "array",
            items: { $ref: "#/components/schemas/ServiceRequestSummary" },
          },
        },
      },
    },

    responses: {
      BadRequest: {
        description: "Dados inválidos ou regra de negócio não atendida",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
      Unauthorized: {
        description: "Token ausente, inválido, expirado ou sessão revogada",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
      Forbidden: {
        description: "Perfil ou escopo territorial sem permissão",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
      NotFound: {
        description: "Recurso não encontrado",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
      Conflict: {
        description:
          "O recurso foi alterado por outra operação ou não está mais disponível no estado esperado",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },

      TooManyRequests: {
        description: "Limite temporário de ações excedido",
        headers: {
          "Retry-After": {
            description: "Tempo recomendado de espera, em segundos",
            schema: {
              type: "integer",
              minimum: 0,
            },
          },
        },
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },

      InternalServerError: {
        description:
          "Erro interno inesperado, sem exposição de detalhes sensíveis",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      },
    },

    parameters: {
      UserId: {
        name: "userId",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
      DepartmentId: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
      ServiceRequestId: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
      ExecutorId: {
        name: "executorId",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
    },
  },

  paths: {
    "/me": {
      get: {
        tags: ["Perfil"],
        summary: "Retorna o perfil e os vínculos do usuário autenticado",
        security: bearerSecurity,
        responses: {
          "200": jsonResponse({
            type: "object",
            properties: { user: { $ref: "#/components/schemas/UserSummary" } },
          }),
          ...commonErrors,
        },
      },
    },
    "/dashboard/department/stats": {
      get: {
        tags: ["Dashboards"],
        summary: "Indicadores isolados da secretaria do responsável",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/DepartmentDashboardStats",
          }),
          ...commonErrors,
        },
      },
    },
    "/dashboard/admin/stats": {
      get: {
        tags: ["Dashboards"],
        summary: "Indicadores globais da administração Urbanize",
        security: bearerSecurity,
        "x-roles": ["ADMIN"],
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
    },
    "/dashboard/manager/stats": {
      get: {
        tags: ["Dashboards"],
        summary: "Indicadores consolidados do município do gestor",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
    },
    "/dashboard/executor/stats": {
      get: {
        tags: ["Dashboards"],
        summary: "Indicadores das solicitações atribuídas ao executor",
        security: bearerSecurity,
        "x-roles": ["EXECUTOR"],
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ExecutorDashboardStats",
          }),
          ...commonErrors,
        },
      },
    },
    "/departments": {
      get: {
        tags: ["Secretarias"],
        summary: "Lista as secretarias do município do gestor",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", minimum: 1, default: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 10 },
          },
          {
            name: "search",
            in: "query",
            schema: { type: "string", maxLength: 120 },
          },
          { name: "isActive", in: "query", schema: { type: "boolean" } },
        ],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/PaginatedResult" }),
          ...commonErrors,
        },
      },
      post: {
        tags: ["Secretarias"],
        summary: "Cria uma secretaria no município do gestor",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        requestBody: jsonRequest({
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            description: { type: "string", maxLength: 500 },
            categories: {
              type: "array",
              maxItems: 50,
              items: {
                $ref: "#/components/schemas/DepartmentCategoryInput",
              },
            },
          },
        }),
        responses: {
          "201": jsonResponse(
            { $ref: "#/components/schemas/Department" },
            "Secretaria criada",
          ),
          ...adminActionErrors,
        },
      },
    },
    "/departments/{id}": {
      get: {
        tags: ["Secretarias"],
        summary: "Consulta uma secretaria do município",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        parameters: [{ $ref: "#/components/parameters/DepartmentId" }],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/Department" }),
          ...commonErrors,
        },
      },
      patch: {
        tags: ["Secretarias"],
        summary: "Atualiza ou ativa/inativa uma secretaria",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        parameters: [{ $ref: "#/components/parameters/DepartmentId" }],
        requestBody: jsonRequest({
          type: "object",
          minProperties: 1,
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            description: { type: "string", nullable: true, maxLength: 500 },
            isActive: { type: "boolean" },
            categories: {
              type: "array",
              maxItems: 50,
              items: {
                $ref: "#/components/schemas/DepartmentCategoryInput",
              },
            },
          },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/Department" }),
          ...adminActionErrors,
        },
      },
    },
    "/departments/{id}/managers": {
      post: {
        tags: ["Usuários operacionais"],
        summary: "Cria um responsável vinculado à secretaria",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        parameters: [{ $ref: "#/components/parameters/DepartmentId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["name", "email", "password", "cpf"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            email: { type: "string", format: "email", maxLength: 180 },
            password: {
              type: "string",
              minLength: 15,
              maxLength: 72,
              format: "password",
              description:
                "Nova senha: mínimo 15 pontos de código, máximo 72 bytes UTF-8 e bloqueio de senhas comuns.",
            },
            phone: { type: "string", maxLength: 20 },
            cpf: {
              type: "string",
              pattern: "^[0-9]{11}$",
              description: "CPF com 11 dígitos e dígitos verificadores válidos.",
            },
            birthDate: { type: "string", format: "date" },
          },
        }),
        responses: {
          "201": jsonResponse(
            { $ref: "#/components/schemas/UserSummary" },
            "Responsável criado",
          ),
          ...adminActionErrors,
        },
      },
    },
    "/service-request-categories": {
      get: {
        tags: ["Solicitações"],
        summary: "Lista as categorias ativas disponíveis para o cidadão",
        security: bearerSecurity,
        "x-roles": ["CITIZEN"],
        parameters: [
          {
            name: "city",
            in: "query",
            required: true,
            schema: { type: "string", minLength: 2, maxLength: 120 },
          },
          {
            name: "state",
            in: "query",
            required: true,
            schema: { type: "string", minLength: 2, maxLength: 2 },
          },
        ],
        responses: {
          "200": jsonResponse({
            type: "object",
            required: ["municipality", "categories"],
            properties: {
              municipality: {
                type: "object",
                required: ["id", "name", "state"],
                properties: {
                  id: { type: "string", format: "uuid" },
                  name: { type: "string" },
                  state: { type: "string" },
                },
              },
              categories: {
                type: "array",
                items: {
                  $ref: "#/components/schemas/AvailableServiceCategory",
                },
              },
            },
          }),
          ...commonErrors,
        },
      },
    },
    "/users/executors": {
      get: {
        tags: ["Usuários operacionais"],
        summary: "Lista executores no escopo permitido",
        security: bearerSecurity,
        "x-roles": ["MANAGER", "DEPARTMENT_MANAGER"],
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", minimum: 1, default: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 10 },
          },
          {
            name: "search",
            in: "query",
            schema: { type: "string", maxLength: 120 },
          },
          { name: "isActive", in: "query", schema: { type: "boolean" } },
        ],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/PaginatedResult" }),
          ...commonErrors,
        },
      },
      post: {
        tags: ["Usuários operacionais"],
        summary: "Cria um executor na secretaria do responsável",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        requestBody: jsonRequest({
          type: "object",
          required: ["name", "email", "password", "cpf"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            email: { type: "string", format: "email", maxLength: 180 },
            password: {
              type: "string",
              minLength: 15,
              maxLength: 72,
              format: "password",
              description:
                "Nova senha: mínimo 15 pontos de código, máximo 72 bytes UTF-8 e bloqueio de senhas comuns.",
            },
            phone: { type: "string", maxLength: 20 },
            cpf: {
              type: "string",
              pattern: "^[0-9]{11}$",
              description: "CPF com 11 dígitos e dígitos verificadores válidos.",
            },
            birthDate: { type: "string", format: "date" },
          },
        }),
        responses: {
          "201": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...adminActionErrors,
        },
      },
    },
    "/users/executors/{userId}/status": {
      patch: {
        tags: ["Usuários operacionais"],
        summary: "Ativa ou inativa um executor no escopo permitido",
        security: bearerSecurity,
        "x-roles": ["MANAGER", "DEPARTMENT_MANAGER"],
        parameters: [{ $ref: "#/components/parameters/UserId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["isActive"],
          properties: { isActive: { type: "boolean" } },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...adminActionErrors,
        },
      },
    },
    "/users/department-managers/{userId}/status": {
      patch: {
        tags: ["Usuários operacionais"],
        summary: "Ativa ou inativa um responsável do mesmo município",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        parameters: [{ $ref: "#/components/parameters/UserId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["isActive"],
          properties: { isActive: { type: "boolean" } },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...adminActionErrors,
        },
      },
    },
    "/service-requests": {
      get: {
        tags: ["Fluxo de solicitações"],
        summary: "Lista solicitações no escopo do perfil autenticado",
        security: bearerSecurity,
        "x-roles": ["ADMIN", "MANAGER", "DEPARTMENT_MANAGER"],
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", minimum: 1, default: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 10 },
          },
          {
            name: "status",
            in: "query",
            description: "Status individual ou PENDING para todas as pendências.",
            schema: {
              oneOf: [
                { $ref: "#/components/schemas/ServiceRequestStatus" },
                { type: "string", enum: ["PENDING"] },
              ],
            },
          },
          {
            name: "categoryId",
            in: "query",
            description: "Categoria, ou OTHER para solicitações sem categoria vinculada.",
            schema: { oneOf: [{ type: "string", format: "uuid" }, { type: "string", enum: ["OTHER"] }] },
          },
          {
            name: "priority",
            in: "query",
            schema: { type: "string", enum: ["LOW", "NORMAL", "HIGH", "URGENT"] },
          },
          { name: "city", in: "query", schema: { type: "string" } },
          { name: "district", in: "query", schema: { type: "string" } },
          { name: "search", in: "query", schema: { type: "string" } },
        ],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/PaginatedResult" }),
          ...commonErrors,
        },
      },
    },
    "/service-requests/executor/my": {
      get: {
        tags: ["Fluxo de solicitações"],
        summary: "Lista solicitações atribuídas ao executor autenticado",
        security: bearerSecurity,
        "x-roles": ["EXECUTOR"],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/PaginatedResult" }),
          ...commonErrors,
        },
      },
    },
    "/service-requests/{id}/forward-to-department": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Encaminha uma solicitação para uma secretaria do município",
        security: bearerSecurity,
        "x-roles": ["MANAGER"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["departmentId"],
          properties: {
            departmentId: { type: "string", format: "uuid" },
            note: { type: "string", maxLength: 500 },
          },
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...adminActionErrors,
        },
      },
    },
    "/service-requests/{id}/priority": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Atualiza a prioridade respeitando o escopo territorial",
        security: bearerSecurity,
        "x-roles": ["MANAGER", "DEPARTMENT_MANAGER"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["priority"],
          properties: {
            priority: { $ref: "#/components/schemas/ServiceRequestPriority" },
          },
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...adminActionErrors,
        },
      },
    },
    "/service-requests/{id}/assign-executor": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Sincroniza os executores atribuídos pela secretaria",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["executorIds"],
          properties: {
            executorIds: {
              type: "array",
              minItems: 1,
              uniqueItems: true,
              items: { type: "string", format: "uuid" },
            },
          },
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...concurrentAdminActionErrors,
        },
      },
    },
    "/service-requests/{id}/executors/{executorId}": {
      delete: {
        tags: ["Fluxo de solicitações"],
        summary: "Remove um executor atribuído pela mesma secretaria",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        parameters: [
          { $ref: "#/components/parameters/ServiceRequestId" },
          { $ref: "#/components/parameters/ExecutorId" },
        ],
        responses: {
          "200": jsonResponse({
            type: "object",
            properties: { message: { type: "string" } },
          }),
          ...concurrentAdminActionErrors,
        },
      },
    },
    "/service-requests/{id}/complete": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Executor envia conclusão com até cinco fotos opcionais",
        security: bearerSecurity,
        "x-roles": ["EXECUTOR"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                properties: {
                  photos: {
                    type: "array",
                    maxItems: 5,
                    description: "Opcional. A conclusão sem fotos também segue para validação da secretaria.",
                    items: { type: "string", format: "binary" },
                  },
                  note: { type: "string", maxLength: 500 },
                },
              },
            },
          },
        },
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...concurrentErrors,
        },
      },
    },
    "/service-requests/{id}/validate-completion": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Responsável aprova a conclusão pendente",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest(
          {
            type: "object",
            properties: { note: { type: "string", maxLength: 500 } },
          },
          false,
        ),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...adminActionErrors,
        },
      },
    },
    "/service-requests/{id}/reject-completion": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Responsável rejeita a conclusão e devolve para execução",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["reason"],
          properties: {
            reason: { type: "string", minLength: 10, maxLength: 500 },
          },
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...adminActionErrors,
        },
      },
    },
    "/service-requests/{id}/return-to-manager": {
      patch: {
        tags: ["Fluxo de solicitações"],
        summary: "Secretaria devolve uma solicitação ao gestor municipal",
        security: bearerSecurity,
        "x-roles": ["DEPARTMENT_MANAGER"],
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["reason"],
          properties: {
            reason: { type: "string", minLength: 10, maxLength: 500 },
          },
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...adminActionErrors,
        },
      },
    },
  },
};
