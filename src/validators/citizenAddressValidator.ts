import { z } from "zod";

const optionalTrimmedString = (max = 120) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value === "" ? undefined : value));

const optionalCoordinate = (
  minimum: number,
  maximum: number,
  message: string,
) =>
  z
    .preprocess(
      (value) =>
        typeof value === "string" && value.trim() !== ""
          ? Number(value)
          : value,
      z.number().finite(message).min(minimum, message).max(maximum, message),
    )
    .optional();

export const citizenAddressSchema = z
  .object({
    label: optionalTrimmedString(80),

    street: z
      .string()
      .trim()
      .min(2, "Rua é obrigatória")
      .max(180, "Rua deve ter no máximo 180 caracteres"),

    number: optionalTrimmedString(20),

    noNumber: z.boolean().optional().default(false),

    complement: optionalTrimmedString(120),

    noComplement: z.boolean().optional().default(false),

    district: z
      .string()
      .trim()
      .min(2, "Bairro é obrigatório")
      .max(120, "Bairro deve ter no máximo 120 caracteres"),

    city: z
      .string()
      .trim()
      .min(2, "Cidade é obrigatória")
      .max(120, "Cidade deve ter no máximo 120 caracteres"),

    state: z
      .string()
      .trim()
      .length(2, "Estado deve ter 2 letras")
      .transform((value) => value.toUpperCase()),

    zipCode: optionalTrimmedString(20),

    latitude: optionalCoordinate(
      -90,
      90,
      "Latitude deve estar entre -90 e 90",
    ),
    longitude: optionalCoordinate(
      -180,
      180,
      "Longitude deve estar entre -180 e 180",
    ),
  })
  .superRefine((data, context) => {
    if (!data.noNumber && !data.number) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["number"],
        message: "Número é obrigatório ou marque a opção sem número",
      });
    }

    const hasLatitude = data.latitude !== undefined;
    const hasLongitude = data.longitude !== undefined;

    if (hasLatitude !== hasLongitude) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasLatitude ? "longitude" : "latitude"],
        message: "Latitude e longitude devem ser informadas juntas",
      });
    }
  });
