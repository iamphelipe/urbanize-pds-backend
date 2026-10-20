const idParameter = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const errors = {
  "400": { description: "Dados ou comprovação inválidos" },
  "401": { description: "Autenticação obrigatória" },
  "403": { description: "Perfil ou vínculo sem permissão" },
  "404": { description: "Registro fora do âmbito de acesso ou inexistente" },
  "409": { description: "Status incompatível, comprovação pendente ou operação concorrente" },
  "429": { description: "Limite de operações excedido" },
};
const operation = (summary: string) => ({
  tags: ["Execução da secretaria"], summary, security: [{ bearerAuth: [] }],
});

export const secretaryExecutionOpenApi = {
  tags: [{ name: "Execução da secretaria", description: "Execução pelo secretário e por terceiros, sob responsabilidade da secretaria." }],
  paths: {
    "/service-requests/{id}/assume-execution": {
      patch: {
        ...operation("Secretário assume a execução sem alterar seu perfil"),
        parameters: [idParameter],
        responses: { "200": { description: "Execução assumida; repetição pelo mesmo secretário é idempotente" }, ...errors },
      },
    },
    "/service-requests/{id}/department-completion": {
      patch: {
        ...operation("Secretário declara a conclusão com aprovação automática"),
        description: "Disponível somente ao DEPARTMENT_MANAGER da secretaria e do município da demanda. Fotos não são obrigatórias: a conclusão fica sob responsabilidade do secretário, com declaração registrada no histórico. A aprovação SECRETARY_DECLARATION não representa revisão independente. Não contorna comprovações pendentes de executores.",
        parameters: [idParameter],
        requestBody: {
          required: true,
          content: { "multipart/form-data": { schema: {
            type: "object",
            required: ["origin", "note", "performedAt", "responsibilityAccepted"],
            properties: {
              origin: { type: "string", enum: ["SECRETARY", "THIRD_PARTY", "SECRETARY_AND_THIRD_PARTY"] },
              note: { type: "string", minLength: 10, maxLength: 1000 },
              performedAt: { type: "string", format: "date-time" },
              responsibilityAccepted: { type: "string", enum: ["true"] },
              photos: { type: "array", maxItems: 5, items: { type: "string", format: "binary" }, description: "Opcional, para compatibilidade com clientes anteriores. JPG, PNG ou WEBP; máximo de 5 MB por foto" },
              thirdPartyProviderId: { type: "string", format: "uuid", description: "Cadastro do mesmo município; incompatível com os campos de novo cadastro" },
              thirdPartyName: { type: "string", minLength: 2, maxLength: 160 },
              thirdPartyDocument: { type: "string", maxLength: 32 },
              externalReference: { type: "string", maxLength: 160 },
            },
          } } },
        },
        responses: { "200": { description: "Demanda COMPLETED e comprovação APPROVED, com responsabilidade e eventos de auditoria gravados na mesma transação" }, ...errors },
      },
    },
    "/third-party-providers": {
      get: {
        ...operation("Lista terceiros do município para reutilizar o cadastro"),
        parameters: [
          { name: "search", in: "query", schema: { type: "string", maxLength: 160 } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
        ],
        responses: { "200": { description: "Cadastros e metadados de paginação; apenas MANAGER e DEPARTMENT_MANAGER" }, ...errors },
      },
    },
    "/third-party-providers/{id}/history": {
      get: {
        ...operation("Consulta até 100 serviços mais recentes do terceiro"),
        description: "Gestor vê o município; secretário vê apenas os serviços da própria secretaria.",
        parameters: [idParameter],
        responses: { "200": { description: "Histórico de serviços no âmbito do usuário autenticado" }, ...errors },
      },
    },
  },
};
