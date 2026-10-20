const bearerSecurity = [{ bearerAuth: [] }];

const commonErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "401": { $ref: "#/components/responses/Unauthorized" },
  "403": { $ref: "#/components/responses/Forbidden" },
  "404": { $ref: "#/components/responses/NotFound" },
  "409": { $ref: "#/components/responses/Conflict" },
  "429": { $ref: "#/components/responses/TooManyRequests" },
  "500": { $ref: "#/components/responses/InternalServerError" },
};

const jsonRequest = (schema: Record<string, unknown>, required = true) => ({
  required,
  content: {
    "application/json": {
      schema,
    },
  },
});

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

const ticketIdParameter = {
  $ref: "#/components/parameters/SupportTicketId",
};

export const supportOpenApi = {
  tags: [
    {
      name: "Atendimento e Suporte",
      description:
        "Chamados do cidadão, filas responsáveis, mensagens e encaminhamentos auditáveis",
    },
  ],

  components: {
    schemas: {
      SupportTicketScope: {
        type: "string",
        enum: ["PLATFORM", "MUNICIPAL_SERVICE"],
      },
      SupportTicketCategory: {
        type: "string",
        enum: [
          "ACCOUNT_ACCESS",
          "ACCOUNT_DATA",
          "TECHNICAL_ERROR",
          "SERVICE_REQUEST_DELAY",
          "SERVICE_REQUEST_EXECUTION",
          "SERVICE_REQUEST_RESULT",
          "MUNICIPAL_GENERAL",
          "OTHER",
        ],
      },
      SupportTicketStatus: {
        type: "string",
        enum: [
          "NEW",
          "IN_PROGRESS",
          "WAITING_CITIZEN",
          "RESOLVED",
          "CLOSED",
          "CANCELED",
        ],
      },
      SupportTicketOwnerType: {
        type: "string",
        enum: ["ADMIN", "MUNICIPALITY", "DEPARTMENT"],
      },
      SupportMessageVisibility: {
        type: "string",
        enum: ["PUBLIC", "INTERNAL"],
      },
      SupportTicket: {
        type: "object",
        required: [
          "id",
          "protocol",
          "scope",
          "category",
          "status",
          "ownerType",
          "responsibleLabel",
          "lastMessageAt",
          "createdAt",
          "updatedAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          protocol: {
            type: "string",
            pattern: "^SUP-[0-9]{8}-[A-F0-9]{6}$",
          },
          scope: { $ref: "#/components/schemas/SupportTicketScope" },
          category: { $ref: "#/components/schemas/SupportTicketCategory" },
          status: { $ref: "#/components/schemas/SupportTicketStatus" },
          ownerType: {
            $ref: "#/components/schemas/SupportTicketOwnerType",
          },
          responsibleLabel: { type: "string" },
          municipality: {
            type: "object",
            nullable: true,
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
              state: { type: "string" },
            },
          },
          department: {
            type: "object",
            nullable: true,
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
            },
          },
          serviceRequest: {
            type: "object",
            nullable: true,
            properties: {
              id: { type: "string", format: "uuid" },
              status: { $ref: "#/components/schemas/ServiceRequestStatus" },
              categoryName: { type: "string" },
              description: { type: "string" },
            },
          },
          unreadCount: { type: "integer", minimum: 0 },
          lastMessageAt: { type: "string", format: "date-time" },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
          resolvedAt: { type: "string", format: "date-time", nullable: true },
          closedAt: { type: "string", format: "date-time", nullable: true },
          canceledAt: { type: "string", format: "date-time", nullable: true },
        },
      },
      SupportMessage: {
        type: "object",
        required: [
          "id",
          "ticketId",
          "content",
          "visibility",
          "type",
          "createdAt",
          "sender",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          ticketId: { type: "string", format: "uuid" },
          content: { type: "string", minLength: 5, maxLength: 4000 },
          visibility: {
            $ref: "#/components/schemas/SupportMessageVisibility",
          },
          type: { type: "string", enum: ["USER", "SYSTEM"] },
          clientMessageId: {
            type: "string",
            format: "uuid",
            nullable: true,
          },
          createdAt: { type: "string", format: "date-time" },
          sender: {
            type: "object",
            required: ["displayName"],
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
              role: {
                allOf: [{ $ref: "#/components/schemas/UserRole" }],
                nullable: true,
              },
              displayName: { type: "string" },
            },
          },
        },
      },
      CreateSupportTicketInput: {
        oneOf: [
          {
            type: "object",
            required: ["scope", "category", "message"],
            additionalProperties: false,
            properties: {
              scope: { type: "string", enum: ["PLATFORM"] },
              category: {
                type: "string",
                enum: [
                  "ACCOUNT_ACCESS",
                  "ACCOUNT_DATA",
                  "TECHNICAL_ERROR",
                  "OTHER",
                ],
              },
              message: { type: "string", minLength: 5, maxLength: 4000 },
            },
          },
          {
            type: "object",
            required: ["scope", "category", "message"],
            additionalProperties: false,
            properties: {
              scope: { type: "string", enum: ["MUNICIPAL_SERVICE"] },
              category: {
                type: "string",
                enum: [
                  "SERVICE_REQUEST_DELAY",
                  "SERVICE_REQUEST_EXECUTION",
                  "SERVICE_REQUEST_RESULT",
                  "MUNICIPAL_GENERAL",
                  "OTHER",
                ],
              },
              serviceRequestId: { type: "string", format: "uuid" },
              message: { type: "string", minLength: 5, maxLength: 4000 },
            },
          },
        ],
      },
      SendSupportMessageInput: {
        type: "object",
        required: ["content"],
        additionalProperties: false,
        properties: {
          content: { type: "string", minLength: 5, maxLength: 4000 },
          visibility: {
            $ref: "#/components/schemas/SupportMessageVisibility",
          },
          clientMessageId: { type: "string", format: "uuid" },
        },
      },
      SupportTicketPage: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/SupportTicket" },
          },
          meta: {
            type: "object",
            required: ["page", "limit", "total", "totalPages"],
            properties: {
              page: { type: "integer", minimum: 1 },
              limit: { type: "integer", minimum: 1 },
              total: { type: "integer", minimum: 0 },
              totalPages: { type: "integer", minimum: 0 },
            },
          },
        },
      },
      SupportRealtimeSession: {
        type: "object",
        required: ["token", "expiresInSeconds"],
        properties: {
          token: {
            type: "string",
            description:
              "Credencial JWT curta, restrita ao handshake do atendimento em tempo real",
          },
          expiresInSeconds: {
            type: "integer",
            minimum: 1,
            example: 60,
          },
        },
      },
    },
    parameters: {
      SupportTicketId: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
    },
  },

  paths: {
    "/support/realtime-session": {
      post: {
        tags: ["Atendimento e Suporte"],
        summary: "Emitir credencial curta para o WebSocket",
        description:
          "Mantém o access token protegido no cliente web. A credencial retornada serve somente para iniciar uma conexão do atendimento em tempo real e não substitui a sessão HTTP.",
        security: bearerSecurity,
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/SupportRealtimeSession",
          }),
          ...commonErrors,
        },
      },
    },
    "/support/tickets": {
      post: {
        tags: ["Atendimento e Suporte"],
        summary: "Abrir um atendimento",
        description:
          "Disponível ao cidadão autenticado. O backend define a fila inicial usando o escopo, a solicitação vinculada, o município, a Secretaria e o status operacional.",
        security: bearerSecurity,
        requestBody: jsonRequest({
          $ref: "#/components/schemas/CreateSupportTicketInput",
        }),
        responses: {
          "201": jsonResponse(
            { $ref: "#/components/schemas/SupportTicket" },
            "Atendimento criado",
          ),
          ...commonErrors,
        },
      },
      get: {
        tags: ["Atendimento e Suporte"],
        summary: "Listar atendimentos acessíveis",
        description:
          "Cidadão vê os próprios chamados; ADMIN vê a fila Urbanize; MANAGER vê o município; DEPARTMENT_MANAGER vê a própria Secretaria.",
        security: bearerSecurity,
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", minimum: 1, default: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 50, default: 20 },
          },
          {
            name: "status",
            in: "query",
            schema: { $ref: "#/components/schemas/SupportTicketStatus" },
          },
          {
            name: "scope",
            in: "query",
            schema: { $ref: "#/components/schemas/SupportTicketScope" },
          },
          {
            name: "category",
            in: "query",
            schema: { $ref: "#/components/schemas/SupportTicketCategory" },
          },
          {
            name: "mine",
            in: "query",
            schema: { type: "boolean" },
          },
          {
            name: "search",
            in: "query",
            schema: { type: "string", maxLength: 80 },
          },
        ],
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/SupportTicketPage",
          }),
          ...commonErrors,
        },
      },
    },
    "/support/tickets/{id}": {
      get: {
        tags: ["Atendimento e Suporte"],
        summary: "Consultar um atendimento",
        security: bearerSecurity,
        parameters: [ticketIdParameter],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/SupportTicket" }),
          ...commonErrors,
        },
      },
    },
    "/support/tickets/{id}/messages": {
      get: {
        tags: ["Atendimento e Suporte"],
        summary: "Listar mensagens com paginação por cursor",
        security: bearerSecurity,
        parameters: [
          ticketIdParameter,
          {
            name: "cursor",
            in: "query",
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          },
        ],
        responses: {
          "200": jsonResponse({
            type: "object",
            properties: {
              data: {
                type: "array",
                items: { $ref: "#/components/schemas/SupportMessage" },
              },
              meta: {
                type: "object",
                properties: {
                  nextCursor: { type: "string", format: "uuid" },
                  hasMore: { type: "boolean" },
                },
              },
            },
          }),
          ...commonErrors,
        },
      },
      post: {
        tags: ["Atendimento e Suporte"],
        summary: "Enviar mensagem por REST",
        description:
          "Fallback transacional do canal WebSocket. Mensagens internas nunca são devolvidas ao cidadão.",
        security: bearerSecurity,
        parameters: [ticketIdParameter],
        requestBody: jsonRequest({
          $ref: "#/components/schemas/SendSupportMessageInput",
        }),
        responses: {
          "200": jsonResponse(
            { $ref: "#/components/schemas/SupportMessage" },
            "Mensagem idempotente já existente",
          ),
          "201": jsonResponse(
            { $ref: "#/components/schemas/SupportMessage" },
            "Mensagem criada",
          ),
          ...commonErrors,
        },
      },
    },
    "/support/tickets/{id}/claim": {
      patch: {
        tags: ["Atendimento e Suporte"],
        summary: "Assumir um atendimento da fila atual",
        security: bearerSecurity,
        parameters: [ticketIdParameter],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/SupportTicket" }),
          ...commonErrors,
        },
      },
    },
    "/support/tickets/{id}/status": {
      patch: {
        tags: ["Atendimento e Suporte"],
        summary: "Atualizar o status do atendimento",
        security: bearerSecurity,
        parameters: [ticketIdParameter],
        requestBody: jsonRequest({
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: {
            status: { $ref: "#/components/schemas/SupportTicketStatus" },
          },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/SupportTicket" }),
          ...commonErrors,
        },
      },
    },
    "/support/tickets/{id}/transfer": {
      post: {
        tags: ["Atendimento e Suporte"],
        summary: "Encaminhar um atendimento",
        description:
          "Exige justificativa. ADMIN encaminha ao Gestor; Secretarias devolvem ao Gestor ou escalam à Equipe Urbanize; trocas entre Secretarias passam pelo Gestor.",
        security: bearerSecurity,
        parameters: [ticketIdParameter],
        requestBody: jsonRequest({
          type: "object",
          required: ["targetOwnerType", "reason"],
          additionalProperties: false,
          properties: {
            targetOwnerType: {
              $ref: "#/components/schemas/SupportTicketOwnerType",
            },
            departmentId: { type: "string", format: "uuid" },
            reason: { type: "string", minLength: 10, maxLength: 500 },
          },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/SupportTicket" }),
          ...commonErrors,
        },
      },
    },
    "/support/tickets/{id}/read": {
      post: {
        tags: ["Atendimento e Suporte"],
        summary: "Marcar o atendimento como lido pelo usuário atual",
        security: bearerSecurity,
        parameters: [ticketIdParameter],
        responses: {
          "200": jsonResponse({
            type: "object",
            required: ["ticketId", "lastReadAt"],
            properties: {
              ticketId: { type: "string", format: "uuid" },
              lastReadAt: { type: "string", format: "date-time" },
            },
          }),
          ...commonErrors,
        },
      },
    },
  },

  websocket: {
    path: "/socket.io",
    transport: "websocket",
    authentication:
      "Credencial curta de /support/realtime-session ou access token móvel em handshake.auth.token; Authorization: Bearer <token> permanece como alternativa não-browser",
    clientEvents: [
      "support:ticket:join",
      "support:ticket:leave",
      "support:message:send",
      "support:ticket:read",
      "support:typing",
    ],
    serverEvents: [
      "support:ticket:created",
      "support:ticket:updated",
      "support:ticket:transferred",
      "support:message:created",
      "support:ticket:read",
      "support:typing",
    ],
  },
};
