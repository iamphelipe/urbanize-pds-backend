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

const sensitiveJsonResponse = (
  schema: Record<string, unknown>,
  description = "Sucesso",
) => ({
  ...jsonResponse(schema, description),
  headers: {
    "Cache-Control": {
      description: "Impede o armazenamento de respostas sensíveis em caches.",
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
});

const jsonRequest = (schema: Record<string, unknown>, required = true) => ({
  required,
  content: {
    "application/json": {
      schema,
    },
  },
});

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

const emailDeliveryError = {
  "502": {
    description: "Falha temporária no envio do e-mail de verificação",
  },
};

const googleAccountLinkEmailDeliveryError = {
  "502": {
    description: "Falha temporária no envio do código de vinculação Google",
  },
};

const emailChangeDeliveryError = {
  "502": {
    description: "Falha temporária no envio do código de alteração de e-mail",
  },
};

const googleAuthenticationUnavailableError = {
  "503": {
    description: "Login com Google temporariamente indisponível",
  },
};

const passwordSchema = {
  type: "string",
  minLength: 15,
  maxLength: 72,
  format: "password",
  description:
    "Nova senha: minimo 15 pontos de codigo, maximo 72 bytes UTF-8, comparada com blocklist local.",
};

const loginPasswordSchema = {
  type: "string",
  maxLength: 72,
  format: "password",
  description:
    "Senha de login: preserva compatibilidade com credenciais legadas, mas respeita o limite seguro do bcrypt.",
};

const authUserResponse = {
  type: "object",
  required: ["accessToken", "user"],
  properties: {
    accessToken: {
      type: "string",
      description: "JWT HS256 usado no header Authorization: Bearer <token>.",
    },
    user: { $ref: "#/components/schemas/UserSummary" },
  },
};

const mobileAuthUserResponse = {
  type: "object",
  required: ["accessToken", "refreshToken", "user"],
  properties: {
    accessToken: {
      type: "string",
      description: "JWT HS256 usado no header Authorization: Bearer <token>.",
    },
    refreshToken: {
      type: "string",
      pattern: "^[A-Fa-f0-9]{128}$",
      description:
        "Segredo rotativo exclusivo do cliente nativo; deve permanecer no armazenamento seguro do sistema operacional.",
    },
    user: { $ref: "#/components/schemas/UserSummary" },
  },
};

const pendingCitizenRegistrationResponse = {
  type: "object",
  required: [
    "message",
    "email",
    "expiresInSeconds",
    "resendAvailableInSeconds",
  ],
  properties: {
    message: {
      type: "string",
    },
    email: {
      type: "string",
      format: "email",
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

const verifiedCitizenMobileAuthResponse = {
  type: "object",
  required: ["token", "accessToken", "refreshToken", "nextStep", "user"],
  properties: {
    ...mobileAuthUserResponse.properties,
    token: {
      type: "string",
      description:
        "Alias temporário de accessToken para compatibilidade móvel.",
    },
    nextStep: {
      type: "string",
      enum: ["ADDRESS_SETUP"],
      description:
        "Próxima etapa obrigatória após confirmar o e-mail do cidadão.",
    },
  },
};

const socialAuthContinuationTokenSchema = {
  type: "string",
  pattern: "^[a-f0-9]{64}$",
  description:
    "Segredo temporário que autoriza exclusivamente a continuação do fluxo social iniciado.",
};

const googleAuthenticatedMobileResponse = {
  type: "object",
  required: ["token", "accessToken", "refreshToken", "nextStep", "user"],
  properties: {
    ...mobileAuthUserResponse.properties,
    token: {
      type: "string",
      description:
        "Alias temporário de accessToken para compatibilidade móvel.",
    },
    nextStep: {
      type: "string",
      enum: ["AUTHENTICATED"],
      description:
        "A conta Google já está vinculada e a sessão móvel foi iniciada.",
    },
  },
};

const pendingGoogleRegistrationResponse = {
  type: "object",
  required: ["nextStep", "continuationToken", "expiresInSeconds", "profile"],
  properties: {
    nextStep: {
      type: "string",
      enum: ["COMPLETE_REGISTRATION"],
    },
    continuationToken: socialAuthContinuationTokenSchema,
    expiresInSeconds: {
      type: "integer",
      minimum: 1,
      example: 900,
    },
    profile: {
      type: "object",
      required: ["name", "email"],
      properties: {
        name: {
          type: "string",
          maxLength: 120,
        },
        email: {
          type: "string",
          format: "email",
          maxLength: 180,
        },
      },
    },
  },
};

const pendingGoogleAccountLinkResponse = {
  type: "object",
  required: [
    "nextStep",
    "continuationToken",
    "email",
    "expiresInSeconds",
    "resendAvailableInSeconds",
  ],
  properties: {
    nextStep: {
      type: "string",
      enum: ["VERIFY_ACCOUNT_LINK"],
    },
    continuationToken: socialAuthContinuationTokenSchema,
    email: {
      type: "string",
      format: "email",
      maxLength: 180,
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

const googleAccountLinkCodeResendResponse = {
  type: "object",
  required: [
    "message",
    "email",
    "expiresInSeconds",
    "resendAvailableInSeconds",
  ],
  properties: {
    message: {
      type: "string",
    },
    email: {
      type: "string",
      format: "email",
      maxLength: 180,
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

const myEmailChangeRequestResponse = {
  type: "object",
  required: [
    "message",
    "email",
    "expiresInSeconds",
    "resendAvailableInSeconds",
  ],
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      example: "Código de confirmação enviado para o novo e-mail",
    },
    email: {
      type: "string",
      format: "email",
      maxLength: 180,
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

const myEmailChangeConfirmResponse = {
  type: "object",
  required: ["message", "email"],
  additionalProperties: false,
  properties: {
    message: {
      type: "string",
      example: "E-mail alterado com sucesso",
    },
    email: {
      type: "string",
      format: "email",
      maxLength: 180,
    },
  },
};

const mobileSessionRequest = jsonRequest({
  type: "object",
  required: ["refreshToken"],
  additionalProperties: false,
  properties: {
    refreshToken: {
      type: "string",
      pattern: "^[A-Fa-f0-9]{128}$",
    },
  },
});

export const coreOpenApi = {
  tags: [
    { name: "Operacional", description: "Health check e smoke checks da API" },
    { name: "Autenticação", description: "Cadastro, login e sessão" },
    { name: "Municípios", description: "Administração de municípios" },
    { name: "Solicitações", description: "Solicitações cidadãs e consultas" },
    { name: "Mídia", description: "Download autenticado de imagens" },
  ],

  paths: {
    "/health": {
      servers: [{ url: "http://localhost:3333" }],
      get: {
        tags: ["Operacional"],
        summary: "Health check operacional fora do prefixo /api",
        security: [],
        responses: {
          "200": jsonResponse({
            type: "object",
            required: ["status", "message"],
            properties: {
              status: { type: "string", example: "OK" },
              message: { type: "string" },
            },
          }),
        },
      },
    },

    "/": {
      get: {
        tags: ["Operacional"],
        summary: "Smoke check publico do prefixo /api",
        security: [],
        responses: {
          "200": jsonResponse({
            type: "object",
            required: ["message"],
            properties: { message: { type: "string" } },
          }),
        },
      },
    },

    "/admin": {
      get: {
        tags: ["Operacional"],
        summary: "Smoke check autenticado para ADMIN",
        security: [{ bearerAuth: [] }],
        "x-roles": ["ADMIN"],
        responses: {
          "200": jsonResponse({
            type: "object",
            required: ["message"],
            properties: { message: { type: "string" } },
          }),
          ...commonErrors,
        },
      },
    },
    "/auth/register": {
      post: {
        tags: ["Autenticação"],
        summary: "Inicia o cadastro de um cidadão e envia o código por e-mail",
        description:
          "Armazena o cadastro como pendente. O cidadão somente é criado após confirmar o código recebido por e-mail.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["name", "email", "password", "birthDate"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 3, maxLength: 120 },
            email: { type: "string", format: "email", maxLength: 180 },
            password: passwordSchema,
            phone: { type: "string", maxLength: 20 },
            cpf: {
              type: "string",
              pattern: "^[0-9]{11}$",
              description: "Opcional. Quando informado, deve ter 11 dígitos e dígitos verificadores válidos.",
            },
            birthDate: {
              type: "string",
              format: "date",
              description: "Obrigatória. O cidadão deve ter 18 anos completos.",
            },
          },
        }),
        responses: {
          "201": jsonResponse(
            pendingCitizenRegistrationResponse,
            "Cadastro pendente criado e código enviado",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
          ...emailDeliveryError,
        },
      },
    },

    "/auth/mobile/verify-email": {
      post: {
        tags: ["Autenticação"],
        summary: "Confirma o e-mail e cria a conta do cidadão",
        description:
          "Valida o código, cria o cidadão, inicia a sessão móvel e indica o cadastro de endereço como próxima etapa.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["email", "code"],
          additionalProperties: false,
          properties: {
            email: {
              type: "string",
              format: "email",
              maxLength: 180,
            },
            code: {
              type: "string",
              pattern: "^[0-9]{6}$",
              example: "123456",
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            verifiedCitizenMobileAuthResponse,
            "E-mail confirmado e sessão móvel iniciada",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/auth/mobile/resend-verification-code": {
      post: {
        tags: ["Autenticação"],
        summary: "Reenvia o código de verificação do cidadão",
        description:
          "Retorna uma resposta genérica mesmo quando não existe cadastro pendente, reduzindo a exposição de contas.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["email"],
          additionalProperties: false,
          properties: {
            email: {
              type: "string",
              format: "email",
              maxLength: 180,
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            pendingCitizenRegistrationResponse,
            "Solicitação de reenvio processada",
          ),
          ...commonErrors,
          ...rateLimitError,
          ...emailDeliveryError,
        },
      },
    },

    "/auth/login": {
      post: {
        tags: ["Autenticação"],
        summary: "Autentica e emite access token e refresh cookie HttpOnly",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["email", "password"],
          additionalProperties: false,
          properties: {
            email: { type: "string", format: "email", maxLength: 180 },
            password: loginPasswordSchema,
          },
        }),
        responses: {
          "200": jsonResponse(authUserResponse),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/auth/refresh": {
      post: {
        tags: ["Autenticação"],
        summary:
          "Rotaciona a sessão usando refresh cookie HttpOnly; frontend não lê o cookie",
        security: [],
        responses: {
          "200": jsonResponse(authUserResponse),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/auth/logout": {
      post: {
        tags: ["Autenticação"],
        summary: "Revoga o refresh token atual e limpa o cookie de sessão",
        security: [],
        responses: {
          "204": { description: "Sessão encerrada" },
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/auth/mobile/login": {
      post: {
        tags: ["Autenticação"],
        summary:
          "Autentica um cliente nativo e emite access e refresh tokens no corpo",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["email", "password"],
          additionalProperties: false,
          properties: {
            email: {
              type: "string",
              format: "email",
              maxLength: 180,
            },
            password: loginPasswordSchema,
          },
        }),
        responses: {
          "200": jsonResponse(mobileAuthUserResponse),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/auth/mobile/google": {
      post: {
        tags: ["Autenticação"],
        summary: "Autentica ou inicia o cadastro do cidadão com Google",
        description:
          "Valida o ID token diretamente com o Google. Se a identidade já estiver vinculada, inicia a sessão. Para um novo cidadão, solicita a conclusão do cadastro. Se o e-mail já existir, envia um código ao endereço cadastrado antes de criar o vínculo.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["idToken"],
          additionalProperties: false,
          properties: {
            idToken: {
              type: "string",
              minLength: 100,
              maxLength: 8192,
              pattern: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$",
              writeOnly: true,
              description:
                "ID token emitido pelo Google para o Client ID aceito pelo backend.",
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            googleAuthenticatedMobileResponse,
            "Conta Google autenticada e sessão móvel iniciada",
          ),
          "202": jsonResponse(
            {
              oneOf: [
                pendingGoogleRegistrationResponse,
                pendingGoogleAccountLinkResponse,
              ],
              discriminator: {
                propertyName: "nextStep",
              },
            },
            "O fluxo precisa ser continuado no aplicativo",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
          ...googleAccountLinkEmailDeliveryError,
          ...googleAuthenticationUnavailableError,
        },
      },
    },

    "/auth/mobile/google/complete-registration": {
      post: {
        tags: ["Autenticação"],
        summary:
          "Conclui o cadastro de um novo cidadão autenticado pelo Google",
        description:
          "Consome uma única vez o token de continuação, cria o cidadão sem senha local, vincula a identidade Google e inicia a sessão móvel.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["continuationToken", "name", "birthDate"],
          additionalProperties: false,
          properties: {
            continuationToken: {
              ...socialAuthContinuationTokenSchema,
              writeOnly: true,
            },
            name: {
              type: "string",
              minLength: 3,
              maxLength: 120,
            },
            phone: {
              type: "string",
              maxLength: 20,
            },
            cpf: {
              type: "string",
              pattern: "^[0-9]{11}$",
              description: "Opcional. Quando informado, deve ter 11 dígitos e dígitos verificadores válidos.",
            },
            birthDate: {
              type: "string",
              format: "date",
              description: "Obrigatória. O cidadão deve ter 18 anos completos.",
            },
          },
        }),
        responses: {
          "201": jsonResponse(
            verifiedCitizenMobileAuthResponse,
            "Cidadão Google criado e sessão móvel iniciada",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/auth/mobile/google/verify-link": {
      post: {
        tags: ["Autenticação"],
        summary: "Confirma o vínculo entre uma conta existente e o Google",
        description:
          "Valida o código enviado ao e-mail já cadastrado. Somente após a confirmação cria o vínculo Google e inicia a sessão móvel.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["continuationToken", "code"],
          additionalProperties: false,
          properties: {
            continuationToken: {
              ...socialAuthContinuationTokenSchema,
              writeOnly: true,
            },
            code: {
              type: "string",
              pattern: "^[0-9]{6}$",
              writeOnly: true,
              description: "Código de vinculação enviado ao e-mail cadastrado.",
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            googleAuthenticatedMobileResponse,
            "Conta vinculada ao Google e sessão móvel iniciada",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/auth/mobile/google/resend-link-code": {
      post: {
        tags: ["Autenticação"],
        summary: "Reenvia o código de vinculação com o Google",
        description:
          "Gera um novo código, invalida o anterior, reinicia o limite de tentativas e respeita o intervalo mínimo de reenvio.",
        security: [],
        requestBody: jsonRequest({
          type: "object",
          required: ["continuationToken"],
          additionalProperties: false,
          properties: {
            continuationToken: {
              ...socialAuthContinuationTokenSchema,
              writeOnly: true,
            },
          },
        }),
        responses: {
          "200": jsonResponse(
            googleAccountLinkCodeResendResponse,
            "Novo código de vinculação enviado",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
          ...googleAccountLinkEmailDeliveryError,
        },
      },
    },

    "/auth/mobile/refresh": {
      post: {
        tags: ["Autenticação"],
        summary: "Rotaciona access e refresh tokens de um cliente nativo",
        security: [],
        requestBody: mobileSessionRequest,
        responses: {
          "200": jsonResponse(mobileAuthUserResponse),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/auth/mobile/logout": {
      post: {
        tags: ["Autenticação"],
        summary: "Revoga o refresh token informado pelo cliente nativo",
        security: [],
        requestBody: mobileSessionRequest,
        responses: {
          "204": { description: "Sessão móvel encerrada" },
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/me": {
      patch: {
        tags: ["Perfil"],
        summary: "Atualiza campos seguros do perfil; e-mail é somente leitura",
        requestBody: jsonRequest({
          type: "object",
          minProperties: 1,
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 3, maxLength: 120 },
            phone: { type: "string", nullable: true, maxLength: 20 },
            birthDate: { type: "string", nullable: true, format: "date" },
          },
        }),
        responses: {
          "200": jsonResponse({
            type: "object",
            required: ["message", "user"],
            properties: {
              message: { type: "string" },
              user: { $ref: "#/components/schemas/UserSummary" },
            },
          }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/me/password": {
      patch: {
        tags: ["Perfil"],
        summary: "Troca a própria senha e invalida sessões antigas",
        requestBody: jsonRequest({
          type: "object",
          required: ["currentPassword", "newPassword", "confirmNewPassword"],
          additionalProperties: false,
          properties: {
            currentPassword: loginPasswordSchema,
            newPassword: passwordSchema,
            confirmNewPassword: loginPasswordSchema,
          },
        }),
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/me/email-change/request-code": {
      post: {
        tags: ["Perfil"],
        summary: "Envia ao novo e-mail um código para confirmar a alteração",
        description:
          "Inicia a troca segura de e-mail do cidadão autenticado. O e-mail atual permanece inalterado até a confirmação correta do código de seis dígitos enviado ao novo endereço.",
        security: [{ bearerAuth: [] }],
        "x-roles": ["CITIZEN"],
        requestBody: jsonRequest({
          type: "object",
          required: ["email"],
          additionalProperties: false,
          properties: {
            email: {
              type: "string",
              format: "email",
              maxLength: 180,
            },
          },
        }),
        responses: {
          "200": sensitiveJsonResponse(
            myEmailChangeRequestResponse,
            "Código de confirmação enviado ao novo e-mail",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
          ...emailChangeDeliveryError,
        },
      },
    },

    "/me/email-change/confirm": {
      post: {
        tags: ["Perfil"],
        summary: "Confirma o código e altera o e-mail do cidadão",
        description:
          "Valida o código enviado ao novo e-mail e, em uma transação, atualiza o e-mail confirmado da conta sem encerrar a sessão atual nem alterar a identidade social vinculada.",
        security: [{ bearerAuth: [] }],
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
          "200": sensitiveJsonResponse(
            myEmailChangeConfirmResponse,
            "E-mail alterado com sucesso",
          ),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/me/staff-email-change/request-code": {
      post: {
        tags: ["Perfil"],
        summary: "Valida a senha atual e envia códigos para os dois endereços",
        security: [{ bearerAuth: [] }],
        "x-roles": ["MANAGER", "DEPARTMENT_MANAGER", "EXECUTOR"],
        requestBody: jsonRequest({
          type: "object",
          required: ["email", "currentPassword"],
          additionalProperties: false,
          properties: {
            email: { type: "string", format: "email", maxLength: 180 },
            currentPassword: loginPasswordSchema,
          },
        }),
        responses: {
          "200": sensitiveJsonResponse(myEmailChangeRequestResponse, "Códigos enviados"),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
          ...emailChangeDeliveryError,
        },
      },
    },
    "/me/staff-email-change/confirm": {
      post: {
        tags: ["Perfil"],
        summary: "Confirma os dois códigos, troca o e-mail e encerra as sessões",
        security: [{ bearerAuth: [] }],
        "x-roles": ["MANAGER", "DEPARTMENT_MANAGER", "EXECUTOR"],
        requestBody: jsonRequest({
          type: "object",
          required: ["code", "currentEmailCode"],
          additionalProperties: false,
          properties: {
            code: { type: "string", pattern: "^[0-9]{6}$" },
            currentEmailCode: { type: "string", pattern: "^[0-9]{6}$" },
          },
        }),
        responses: {
          "200": sensitiveJsonResponse(myEmailChangeConfirmResponse, "E-mail alterado com sucesso"),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/me/address": {
      get: {
        tags: ["Perfil"],
        summary: "Retorna o endereço do cidadão autenticado",
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
      post: {
        tags: ["Perfil"],
        summary: "Cria o endereço do cidadão autenticado",
        responses: {
          "201": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
      put: {
        tags: ["Perfil"],
        summary: "Atualiza o endereço do cidadão autenticado",
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/users/managers": {
      post: {
        tags: ["Usuários operacionais"],
        summary: "ADMIN cria gestor municipal",
        requestBody: jsonRequest({
          type: "object",
          required: ["name", "email", "password", "cpf", "municipalityId"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 3, maxLength: 120 },
            email: { type: "string", format: "email", maxLength: 180 },
            password: passwordSchema,
            phone: { type: "string", maxLength: 20 },
            cpf: {
              type: "string",
              pattern: "^[0-9]{11}$",
              description: "CPF com 11 dígitos e dígitos verificadores válidos.",
            },
            birthDate: { type: "string", format: "date" },
            municipalityId: { type: "string", format: "uuid" },
          },
        }),
        responses: {
          "201": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/users": {
      get: {
        tags: ["Usuários operacionais"],
        summary: "Lista usuários no escopo de ADMIN ou MANAGER",
        parameters: [
          {
            name: "page",
            in: "query",
            schema: { type: "integer", minimum: 1 },
          },
          {
            name: "limit",
            in: "query",
            schema: { type: "integer", minimum: 1, maximum: 100 },
          },
          { name: "search", in: "query", schema: { type: "string" } },
          {
            name: "role",
            in: "query",
            schema: { $ref: "#/components/schemas/UserRole" },
          },
          { name: "isActive", in: "query", schema: { type: "boolean" } },
        ],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/PaginatedResult" }),
          ...commonErrors,
        },
      },
    },

    "/users/{userId}": {
      patch: {
        tags: ["Usuários operacionais"],
        summary: "Atualiza campos administrativos seguros de usuário",
        parameters: [{ $ref: "#/components/parameters/UserId" }],
        requestBody: jsonRequest({
          type: "object",
          minProperties: 1,
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            phone: { type: "string", maxLength: 20 },
            birthDate: { type: "string", format: "date" },
            municipalityId: { type: "string", format: "uuid" },
          },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/users/{userId}/role": {
      patch: {
        tags: ["Usuários operacionais"],
        summary: "ADMIN altera cargo e invalida sessões",
        parameters: [{ $ref: "#/components/parameters/UserId" }],
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/users/{userId}/status": {
      patch: {
        tags: ["Usuários operacionais"],
        summary: "ADMIN ativa/inativa usuário e invalida sessões",
        parameters: [{ $ref: "#/components/parameters/UserId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["isActive"],
          additionalProperties: false,
          properties: { isActive: { type: "boolean" } },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/users/{userId}/password": {
      patch: {
        tags: ["Usuários operacionais"],
        summary: "ADMIN redefine senha e invalida sessões",
        parameters: [{ $ref: "#/components/parameters/UserId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["newPassword"],
          additionalProperties: false,
          properties: { newPassword: passwordSchema },
        }),
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/UserSummary" }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/municipalities": {
      get: {
        tags: ["Municípios"],
        summary: "ADMIN lista municípios",
        responses: {
          "200": jsonResponse({ $ref: "#/components/schemas/PaginatedResult" }),
          ...commonErrors,
        },
      },
      post: {
        tags: ["Municípios"],
        summary: "ADMIN cria município",
        responses: {
          "201": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/municipalities/availability": {
      get: {
        tags: ["Municípios"],
        summary: "Consulta pública de disponibilidade de município",
        security: [],
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
    },

    "/municipalities/{id}": {
      get: {
        tags: ["Municípios"],
        summary: "ADMIN consulta município",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
      put: {
        tags: ["Municípios"],
        summary: "ADMIN atualiza município",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
      delete: {
        tags: ["Municípios"],
        summary: "ADMIN remove/inativa município conforme regra atual",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/service-requests": {
      post: {
        tags: ["Solicitações"],
        summary: "Cidadão cria solicitação com até cinco imagens opcionais",
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: [
                  "description",
                  "categoryId",
                  "latitude",
                  "longitude",
                  "street",
                  "district",
                  "city",
                  "state",
                ],
                properties: {
                  description: {
                    type: "string",
                    minLength: 10,
                    maxLength: 1000,
                  },
                  categoryId: {
                    oneOf: [
                      { type: "string", format: "uuid" },
                      { type: "string", enum: ["OTHER"] },
                    ],
                    description:
                      "Escolha obrigatória: UUID de categoria ativa do município ou OTHER para selecionar Outros explicitamente e manter a triagem manual.",
                  },
                  latitude: { type: "number" },
                  longitude: { type: "number" },
                  street: { type: "string", maxLength: 160 },
                  district: { type: "string", maxLength: 120 },
                  complement: { type: "string", maxLength: 160 },
                  city: { type: "string", maxLength: 120 },
                  state: { type: "string", minLength: 2, maxLength: 2 },
                  zipCode: { type: "string", maxLength: 12 },
                  images: {
                    type: "array",
                    maxItems: 5,
                    description: "Opcional. A solicitação pode ser registrada sem fotos.",
                    items: { type: "string", format: "binary" },
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": jsonResponse({
            $ref: "#/components/schemas/CitizenServiceRequest",
          }),
          ...commonErrors,
          "413": { description: "Arquivo acima de 5 MiB ou corpo excedido" },
          "415": { description: "Tipo de arquivo não suportado" },
          ...rateLimitError,
        },
      },
    },

    "/service-requests/my": {
      get: {
        tags: ["Solicitações"],
        summary: "Cidadão lista as próprias solicitações",
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/CitizenServiceRequestPage",
          }),
        },
      },
    },

    "/service-requests/map": {
      get: {
        tags: ["Solicitações"],
        summary: "ADMIN/MANAGER consulta pontos no mapa",
        responses: {
          "200": jsonResponse({
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: [
                "id",
                "latitude",
                "longitude",
                "status",
                "categoryId",
                "categoryName",
                "priority",
                "departmentId",
                "department",
                "district",
                "city",
                "createdAt",
              ],
              properties: {
                id: {
                  type: "string",
                  format: "uuid",
                },
                latitude: {
                  type: "number",
                  format: "double",
                  minimum: -90,
                  maximum: 90,
                },
                longitude: {
                  type: "number",
                  format: "double",
                  minimum: -180,
                  maximum: 180,
                },
                status: {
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
                },
                categoryId: { type: "string", format: "uuid", nullable: true },
                categoryName: { type: "string" },
                priority: {
                  type: "string",
                  enum: ["LOW", "NORMAL", "HIGH", "URGENT"],
                },
                departmentId: {
                  type: "string",
                  format: "uuid",
                  nullable: true,
                },
                department: {
                  type: "object",
                  nullable: true,
                  additionalProperties: false,
                  required: ["id", "name"],
                  properties: {
                    id: {
                      type: "string",
                      format: "uuid",
                    },
                    name: {
                      type: "string",
                    },
                  },
                },
                district: {
                  type: "string",
                },
                city: {
                  type: "string",
                },
                createdAt: {
                  type: "string",
                  format: "date-time",
                },
              },
            },
          }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/stats": {
      get: {
        tags: ["Solicitações"],
        summary: "Indicadores gerais de solicitações no escopo",
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/stats/location": {
      get: {
        tags: ["Solicitações"],
        summary: "Indicadores por localização no escopo",
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/stats/monthly": {
      get: {
        tags: ["Solicitações"],
        summary: "Indicadores mensais no escopo",
        responses: {
          "200": jsonResponse({ type: "object", additionalProperties: true }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/images": {
      get: {
        tags: ["Mídia"],
        summary: "Lista imagens de solicitações no escopo ADMIN/MANAGER",
        responses: {
          "200": jsonResponse({
            type: "array",
            items: { type: "object", additionalProperties: true },
          }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/{id}": {
      get: {
        tags: ["Solicitações"],
        summary: "Consulta solicitação por ID respeitando tenant e papel",
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        responses: {
          "200": jsonResponse({
            oneOf: [
              {
                $ref: "#/components/schemas/CitizenServiceRequest",
              },
              {
                $ref: "#/components/schemas/ServiceRequestSummary",
              },
            ],
          }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/{id}/history": {
      get: {
        tags: ["Solicitações"],
        summary: "Lista histórico autorizado da solicitação",
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        responses: {
          "200": jsonResponse({
            anyOf: [
              {
                type: "array",
                items: {
                  $ref: "#/components/schemas/CitizenServiceRequestHistoryItem",
                },
              },
              {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: true,
                },
              },
            ],
          }),
          ...commonErrors,
        },
      },
    },

    "/service-requests/{id}/status": {
      patch: {
        tags: ["Solicitações"],
        summary: "Atualiza status legado permitido por papel",
        parameters: [{ $ref: "#/components/parameters/ServiceRequestId" }],
        requestBody: jsonRequest({
          type: "object",
          required: ["status"],
          properties: {
            status: { $ref: "#/components/schemas/ServiceRequestStatus" },
            note: { type: "string", maxLength: 500 },
          },
        }),
        responses: {
          "200": jsonResponse({
            $ref: "#/components/schemas/ServiceRequestSummary",
          }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/service-requests/{id}/image/{imageId}": {
      delete: {
        tags: ["Mídia"],
        summary: "Remove imagem de solicitação sem apagar conclusões",
        parameters: [
          { $ref: "#/components/parameters/ServiceRequestId" },
          {
            name: "imageId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": jsonResponse({
            type: "object",
            properties: { message: { type: "string" } },
          }),
          ...commonErrors,
          ...conflictError,
          ...rateLimitError,
        },
      },
    },

    "/uploads/{fileName}": {
      servers: [{ url: "http://localhost:3333" }],
      get: {
        tags: ["Mídia"],
        summary: "Baixa imagem de solicitação com Authorization Bearer",
        parameters: [
          {
            name: "fileName",
            in: "path",
            required: true,
            schema: {
              type: "string",
              pattern: "^[A-Za-z0-9_-]+\\.(jpe?g|png|webp)$",
            },
          },
        ],
        responses: {
          "200": {
            description: "Imagem privada",
            headers: {
              "X-Content-Type-Options": {
                schema: { type: "string", example: "nosniff" },
              },
              "Cache-Control": {
                schema: { type: "string", example: "private, no-store" },
              },
            },
            content: {
              "image/jpeg": { schema: { type: "string", format: "binary" } },
              "image/png": { schema: { type: "string", format: "binary" } },
              "image/webp": { schema: { type: "string", format: "binary" } },
            },
          },
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },

    "/uploads/service-request-completions/{fileName}": {
      servers: [{ url: "http://localhost:3333" }],
      get: {
        tags: ["Mídia"],
        summary: "Baixa foto de conclusão com Authorization Bearer",
        parameters: [
          {
            name: "fileName",
            in: "path",
            required: true,
            schema: {
              type: "string",
              pattern: "^[A-Za-z0-9_-]+\\.(jpe?g|png|webp)$",
            },
          },
        ],
        responses: {
          "200": {
            description: "Imagem privada",
            headers: {
              "X-Content-Type-Options": {
                schema: { type: "string", example: "nosniff" },
              },
              "Cache-Control": {
                schema: { type: "string", example: "private, no-store" },
              },
            },
            content: {
              "image/jpeg": { schema: { type: "string", format: "binary" } },
              "image/png": { schema: { type: "string", format: "binary" } },
              "image/webp": { schema: { type: "string", format: "binary" } },
            },
          },
          ...commonErrors,
          ...rateLimitError,
        },
      },
    },
  },
};
