import { coreOpenApi } from "./coreOpenApi";

// Response shapes are the same as the existing social-auth flow.
const paths: Record<string, any> = {};
for (const [path, item] of Object.entries(coreOpenApi.paths)) {
  if (!path.startsWith("/auth/mobile/google")) continue;
  paths[path.replace("/google", "/apple")] = JSON.parse(JSON.stringify(item).replace(/Google/g, "Apple"));
}
const tokenSchema = paths["/auth/mobile/apple"].post.requestBody.content["application/json"].schema;
tokenSchema.required = ["idToken", "authorizationCode", "challengeToken"];
tokenSchema.properties.authorizationCode = { type: "string", minLength: 1, maxLength: 8192, writeOnly: true, description: "Código de autorização Apple de uso único." };
tokenSchema.properties.challengeToken = { type: "string", pattern: "^[a-f0-9]{64}$", writeOnly: true, description: "Desafio criado pelo servidor antes de abrir o login nativo." };
tokenSchema.properties.name = { type: "string", minLength: 1, maxLength: 120, description: "Nome retornado apenas na primeira autorização Apple; não é uma credencial." };
paths["/auth/mobile/apple"].post.description = "Valida assinatura RS256, issuer, audience, validade e nonce Apple; consome o desafio uma única vez e troca o código com a Apple. Aceita email privado da Apple. Tokens do provedor nunca são retornados ao cliente.";
paths["/auth/mobile/apple/challenge"] = {
  post: {
    tags: ["Autenticação"], summary: "Cria um desafio de uso único para login Apple", security: [],
    responses: {
      "200": { description: "Desafio válido por cinco minutos. Enviar nonce e state ao login nativo.", content: { "application/json": { schema: {
        type: "object", required: ["challengeToken", "nonce", "expiresInSeconds"], properties: {
          challengeToken: { type: "string", pattern: "^[a-f0-9]{64}$" }, nonce: { type: "string", pattern: "^[a-f0-9]{64}$" }, expiresInSeconds: { type: "integer", example: 300 },
        },
      } } } },
      "429": { description: "Limite de tentativas excedido" }, "503": { description: "Login Apple ainda não configurado" },
    },
  },
};

export const appleAuthOpenApi = { paths };
