const bearerSecurity = [{ bearerAuth: [] }];

const jsonResponse = (
  schema: Record<string, unknown>,
  description = "Sucesso",
) => ({
  description,
  headers: {
    "Cache-Control": {
      description:
        "Impede o armazenamento de respostas sensíveis em caches.",
      schema: {
        type: "string",
        example: "no-store",
      },
    },
    Pragma: {
      description:
        "Compatibilidade com clientes HTTP que utilizam a diretiva no-cache.",
      schema: {
        type: "string",
        example: "no-cache",
      },
    },
  },
  content: {
    "application/json": {
      schema,
    },
  },
});

const jsonRequest = (schema: Record<string, unknown>) => ({
  required: true,
  content: {
    "application/json": {
      schema,
    },
  },
});

const requestCodeErrors = {
  "401": { $ref: "#/components/responses/Unauthorized" },
  "403": { $ref: "#/components/responses/Forbidden" },
  "409": { $ref: "#/components/responses/Conflict" },
  "429": { $ref: "#/components/responses/TooManyRequests" },
  "500": { $ref: "#/components/responses/InternalServerError" },
  "502": {
    description:
      "Falha temporária no envio do código de confirmação por e-mail",
  },
};

const confirmDeletionErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  ...requestCodeErrors,
};

const reactivationErrors = {
  "400": { $ref: "#/components/responses/BadRequest" },
  "429": { $ref: "#/components/responses/TooManyRequests" },
  "500": { $ref: "#/components/responses/InternalServerError" },
};

const requestCodeResponse = {
  type: "object",
  required: [
    "message",
    "expiresInSeconds",
    "resendAvailableInSeconds",
  ],
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      example:
        "Código de confirmação enviado para o e-mail cadastrado",
    },
    expiresInSeconds: {
      type: "integer",
      minimum: 1,
      example: 600,
    },
    resendAvailableInSeconds: {
      type: "integer",
      minimum: 1,
      example: 60,
    },
  },
};

const confirmDeletionResponse = {
  type: "object",
  required: [
    "message",
    "scheduledFor",
    "recoveryPeriodDays",
  ],
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      example:
        "Conta bloqueada e exclusão definitiva agendada",
    },
    scheduledFor: {
      type: "string",
      format: "date-time",
      description:
        "Data e hora em UTC previstas para a exclusão definitiva.",
    },
    recoveryPeriodDays: {
      type: "integer",
      minimum: 1,
      example: 7,
    },
  },
};

const reactivationResponse = {
  type: "object",
  required: ["message"],
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      example:
        "Exclusão cancelada. A conta foi reativada com sucesso.",
    },
  },
};

export const citizenAccountDeletionOpenApi = {
  tags: [
    {
      name: "Exclusão de conta",
      description:
        "Confirmação, agendamento e reativação da conta do cidadão",
    },
  ],

  paths: {
    "/me/account-deletion/request-code": {
      post: {
        tags: ["Exclusão de conta"],
        summary:
          "Envia ao cidadão um código para confirmar a exclusão da conta",
        description:
          "Envia um código de seis dígitos ao e-mail verificado. A conta continua ativa até o código ser confirmado. O código expira em dez minutos e um novo envio fica disponível após o período de espera informado.",
        security: bearerSecurity,
        "x-roles": ["CITIZEN"],
        responses: {
          "200": jsonResponse(
            requestCodeResponse,
            "Código de confirmação enviado",
          ),
          ...requestCodeErrors,
        },
      },
    },

    "/me/account-deletion/confirm": {
      post: {
        tags: ["Exclusão de conta"],
        summary:
          "Bloqueia a conta e agenda sua exclusão definitiva",
        description:
          "Confirma o código recebido, bloqueia imediatamente o acesso, invalida as sessões existentes e agenda a exclusão definitiva para sete dias depois. Um link de reativação de uso único é enviado ao e-mail cadastrado. Se esse e-mail não puder ser enviado, o agendamento é desfeito.",
        security: bearerSecurity,
        "x-roles": ["CITIZEN"],
        requestBody: jsonRequest({
          type: "object",
          required: ["code"],
          additionalProperties: false,
          properties: {
            code: {
              type: "string",
              pattern: "^[0-9]{6}$",
              example: "123456",
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            confirmDeletionResponse,
            "Conta bloqueada e exclusão agendada",
          ),
          ...confirmDeletionErrors,
        },
      },
    },

    "/auth/account-reactivation": {
      post: {
        tags: ["Exclusão de conta"],
        summary:
          "Cancela a exclusão agendada e reativa a conta",
        description:
          "Consome o token de uso único recebido por e-mail, desde que o prazo de sete dias ainda não tenha terminado. A operação não inicia uma sessão; após a reativação, o cidadão deve entrar novamente no aplicativo.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["token"],
          additionalProperties: false,
          properties: {
            token: {
              type: "string",
              pattern: "^[a-f0-9]{64}$",
              description:
                "Token aleatório de uso único recebido por e-mail.",
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            reactivationResponse,
            "Exclusão cancelada e conta reativada",
          ),
          ...reactivationErrors,
        },
      },
    },
  },
};
