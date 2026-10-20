import { OAuth2Client } from "google-auth-library";
import { z } from "zod";

import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import { normalizeUserEmail } from "../utils/userIdentity";

const googleOAuthClient = new OAuth2Client();

const GOOGLE_TOKEN_ISSUERS = new Set([
  "accounts.google.com",
  "https://accounts.google.com",
]);

const googleEmailSchema = z
  .string()
  .trim()
  .email()
  .max(180)
  .transform(normalizeUserEmail);

export interface VerifiedGoogleIdentity {
  subject: string;
  email: string;
  name?: string;
}

export async function verifyGoogleIdToken(
  idToken: string,
): Promise<VerifiedGoogleIdentity> {
  if (!env.GOOGLE_AUTH_CLIENT_ID) {
    throw new AppError(
      503,
      "Login com Google indisponível. Tente novamente mais tarde.",
    );
  }

  try {
    const ticket = await googleOAuthClient.verifyIdToken({
      idToken,
      audience: env.GOOGLE_AUTH_CLIENT_ID,
    });

    const payload = ticket.getPayload();

    if (
      !payload ||
      !payload.sub ||
      payload.sub.length > 255 ||
      !payload.email ||
      payload.email_verified !== true ||
      !GOOGLE_TOKEN_ISSUERS.has(payload.iss ?? "")
    ) {
      throw new Error("Payload Google inválido");
    }

    const parsedEmail = googleEmailSchema.safeParse(
      payload.email,
    );

    if (!parsedEmail.success) {
      throw new Error("E-mail Google inválido");
    }

    const rawName = payload.name?.trim();

    const name =
      rawName && rawName.length <= 120
        ? rawName
        : undefined;

    return {
      subject: payload.sub,
      email: parsedEmail.data,
      name,
    };
  } catch {
    throw new AppError(
      401,
      "Não foi possível autenticar com o Google",
    );
  }
}
