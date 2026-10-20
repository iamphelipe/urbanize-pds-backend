import { env } from "../config/env";

export interface DemandEmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface DemandEmailTransport {
  send(message: DemandEmailMessage, idempotencyKey: string): Promise<string>;
}

export class DemandEmailTransportError extends Error {
  constructor(readonly code: string, readonly retryable: boolean) {
    super("Falha no envio do aviso de demanda");
    this.name = "DemandEmailTransportError";
  }
}

// The same Resend account as registration/recovery, with a bounded request timeout.
export const demandEmailTransport: DemandEmailTransport = {
  async send(message, idempotencyKey) {
    if (env.MAIL_TRANSPORT !== "resend") {
      throw new DemandEmailTransportError("MAIL_TRANSPORT_DISABLED", false);
    }
    let response: Response;
    try {
      response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ ...message, to: [message.to] }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new DemandEmailTransportError("RESEND_NETWORK_ERROR", true);
    }

    let body: { id?: unknown; name?: unknown };
    try {
      body = await response.json();
    } catch {
      throw new DemandEmailTransportError("RESEND_INVALID_RESPONSE", true);
    }
    if (!response.ok) {
      throw new DemandEmailTransportError(`RESEND_HTTP_${response.status}`,
        response.status === 408 || response.status === 429 || response.status >= 500 ||
        (response.status === 409 && body.name === "concurrent_idempotent_requests"));
    }
    if (typeof body.id !== "string" || !body.id) {
      throw new DemandEmailTransportError("RESEND_MISSING_MESSAGE_ID", true);
    }
    return body.id;
  },
};
