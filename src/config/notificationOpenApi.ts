const commonErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "401": { $ref: "#/components/responses/Unauthorized" },
  "403": { $ref: "#/components/responses/Forbidden" },
  "404": { $ref: "#/components/responses/NotFound" },
  "500": { $ref: "#/components/responses/InternalServerError" },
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

const notificationTypeEnum = [
  "SERVICE_REQUEST_CREATED",
  "SERVICE_REQUEST_ROUTED",
  "SERVICE_REQUEST_EXECUTOR_ASSIGNED",
  "SERVICE_REQUEST_STATUS_CHANGED",
  "SERVICE_REQUEST_PRIORITY_CHANGED",
  "SERVICE_REQUEST_COMPLETION_SUBMITTED",
  "SERVICE_REQUEST_COMPLETION_REJECTED",
];

export const notificationOpenApi = {
  tags: [
    {
      name: "Notificações",
      description:
        "Consulta e leitura de notificações persistentes do usuário autenticado.",
    },
  ],

  components: {
    schemas: {
      NotificationType: {
        type: "string",
        enum: notificationTypeEnum,
      },
      Notification: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "userId",
          "municipalityId",
          "type",
          "title",
          "message",
          "data",
          "readAt",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          userId: { type: "string", format: "uuid" },
          municipalityId: {
            type: "string",
            format: "uuid",
            nullable: true,
          },
          type: { $ref: "#/components/schemas/NotificationType" },
          title: { type: "string", maxLength: 255 },
          message: { type: "string", maxLength: 1000 },
          data: {
            type: "object",
            nullable: true,
            additionalProperties: true,
            example: {
              serviceRequestId: "00000000-0000-0000-0000-000000000000",
            },
          },
          readAt: {
            type: "string",
            format: "date-time",
            nullable: true,
          },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      NotificationPage: {
        type: "object",
        additionalProperties: false,
        required: ["data", "meta"],
        properties: {
          data: {
            type: "array",
            items: { $ref: "#/components/schemas/Notification" },
          },
          meta: {
            type: "object",
            additionalProperties: false,
            required: ["page", "limit", "total", "totalPages"],
            properties: {
              page: { type: "integer", minimum: 1, example: 1 },
              limit: {
                type: "integer",
                minimum: 1,
                maximum: 100,
                example: 20,
              },
              total: { type: "integer", minimum: 0, example: 4 },
              totalPages: { type: "integer", minimum: 0, example: 1 },
            },
          },
        },
      },
      NotificationUnreadCount: {
        type: "object",
        additionalProperties: false,
        required: ["count"],
        properties: {
          count: { type: "integer", minimum: 0, example: 4 },
        },
      },
    },
    parameters: {
      NotificationId: {
        name: "id",
        in: "path",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
    },
  },

  paths: {
    "/notifications": {
      get: {
        tags: ["Notificações"],
        summary: "Lista notificações do usuário autenticado",
        description:
          "Retorna somente notificações pertencentes ao usuário autenticado. Não aceita userId por query ou body.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", minimum: 1, default: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: {
              type: "integer",
              minimum: 1,
              maximum: 100,
              default: 20,
            },
          },
          {
            name: "unreadOnly",
            in: "query",
            schema: { type: "boolean", default: false },
          },
        ],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/NotificationPage" }),
          ...commonErrors,
        },
      },
    },
    "/notifications/unread-count": {
      get: {
        tags: ["Notificações"],
        summary: "Conta notificações não lidas do usuário autenticado",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/NotificationUnreadCount",
          }),
          ...commonErrors,
        },
      },
    },
    "/notifications/read-all": {
      patch: {
        tags: ["Notificações"],
        summary: "Marca todas as notificações próprias como lidas",
        description:
          "Atualiza apenas notificações não lidas do usuário autenticado.",
        security: [{ bearerAuth: [] }],
        responses: {
          "200": jsonResponse({
            type: "object",
            additionalProperties: false,
            required: ["count"],
            properties: {
              count: {
                type: "integer",
                minimum: 0,
                description: "Quantidade de notificações alteradas.",
              },
            },
          }),
          ...commonErrors,
        },
      },
    },
    "/notifications/{id}/read": {
      patch: {
        tags: ["Notificações"],
        summary: "Marca uma notificação própria como lida",
        description:
          "Retorna 404 quando a notificação não pertence ao usuário autenticado, evitando enumeração.",
        security: [{ bearerAuth: [] }],
        parameters: [{ $ref: "#/components/parameters/NotificationId" }],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/Notification" }),
          ...commonErrors,
        },
      },
    },
  },
};
