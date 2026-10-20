import { z } from "zod";

export const departmentExecutionCompletionSchema = z.object({
  origin: z.enum(["SECRETARY", "THIRD_PARTY", "SECRETARY_AND_THIRD_PARTY"]),
  note: z.string().trim().min(10, "Descreva o serviço com pelo menos 10 caracteres").max(1000),
  performedAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  responsibilityAccepted: z.literal("true", { error: "Confirme a responsabilidade pela conclusão" }),
  thirdPartyProviderId: z.string().uuid().optional(),
  thirdPartyName: z.string().trim().min(2).max(160).optional(),
  thirdPartyDocument: z.string().trim().min(1).max(32).optional(),
  externalReference: z.string().trim().max(160).optional(),
}).strict().superRefine((data, context) => {
  const external = data.origin !== "SECRETARY";
  if (external && !data.thirdPartyProviderId && !data.thirdPartyName) {
    context.addIssue({ code: "custom", path: ["thirdPartyName"], message: "Informe a empresa ou o profissional responsável" });
  }
  if (data.thirdPartyProviderId && (data.thirdPartyName || data.thirdPartyDocument)) {
    context.addIssue({ code: "custom", path: ["thirdPartyProviderId"], message: "Selecione um terceiro existente ou informe um novo cadastro" });
  }
  if (!external && (data.thirdPartyProviderId || data.thirdPartyName || data.thirdPartyDocument || data.externalReference)) {
    context.addIssue({ code: "custom", path: ["origin"], message: "Dados de terceiro só podem ser informados na execução por terceiros" });
  }
  if (data.performedAt.getTime() > Date.now() + 60_000) {
    context.addIssue({ code: "custom", path: ["performedAt"], message: "A conclusão não pode ter uma data futura" });
  }
});

export const thirdPartyListQuerySchema = z.object({
  search: z.string().trim().max(160).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type DepartmentExecutionCompletionInput = z.infer<typeof departmentExecutionCompletionSchema>;
