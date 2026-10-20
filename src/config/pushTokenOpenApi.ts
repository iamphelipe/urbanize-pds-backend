const jsonRequest = (schema: Record<string, unknown>) => ({
  required: true,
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

const authenticationErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "401": { $ref: "#/components/responses/Unauthorized" },
};

const expoPushTokenProperty = {
  type: "string",
  maxLength: 255,
  pattern: "^(ExpoPushToken|ExponentPushToken)\\[[A-Za-z0-9_-]+\\]$",
  example: "ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]",
};

export const pushTokenOpenApi = {
  tags: [
    {
      name: "Push Tokens",
      description:
        "Registro e desregistro de Expo Push Tokens do usuário autenticado.",
    },
  ],

  components: {
    schemas: {
      PushPlatform: {
        type: "string",
        enum: ["IOS", "ANDROID"],
      },
      PushTokenRegistrationRequest: {
        type: "object",
        additionalProperties: false,
        required: ["expoPushToken", "platform"],
        properties: {
          expoPushToken: expoPushTokenProperty,
          platform: { $ref: "#/components/schemas/PushPlatform" },
        },
      },
      PushTokenRegistrationResponse: {
        type: "object",
        additionalProperties: false,
        required: ["id", "platform", "isActive", "lastSeenAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          platform: { $ref: "#/components/schemas/PushPlatform" },
          isActive: { type: "boolean", example: true },
          lastSeenAt: { type: "string", format: "date-time" },
        },
      },
      PushTokenUnregistrationRequest: {
        type: "object",
        additionalProperties: false,
        required: ["expoPushToken"],
        properties: {
          expoPushToken: expoPushTokenProperty,
        },
      },
      PushTokenUnregistrationResponse: {
        type: "object",
        additionalProperties: false,
        required: ["success"],
        properties: {
          success: { type: "boolean", example: true },
        },
      },
    },
  },

  paths: {
    "/push-tokens": {
      post: {
        tags: ["Push Tokens"],
        summary: "Registra ou atualiza um Expo Push Token",
        description:
          "Associa o token ao usuário do JWT. Um token já associado a outra conta é transferido para a conta autenticada.",
        security: [{ bearerAuth: [] }],
        requestBody: jsonRequest({
          $ref: "#/components/schemas/PushTokenRegistrationRequest",
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/PushTokenRegistrationResponse",
          }),
          ...authenticationErrors,
        },
      },
      delete: {
        tags: ["Push Tokens"],
        summary: "Desativa um Expo Push Token próprio",
        description:
          "Desativa somente o token pertencente ao usuário do JWT. A operação é idempotente.",
        security: [{ bearerAuth: [] }],
        requestBody: jsonRequest({
          $ref: "#/components/schemas/PushTokenUnregistrationRequest",
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/PushTokenUnregistrationResponse",
          }),
          ...authenticationErrors,
        },
      },
    },
  },
};
