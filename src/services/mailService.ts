import { Resend } from "resend";

import { env } from "../config/env";

const resendClient =
  env.MAIL_TRANSPORT === "resend"
    ? new Resend(env.RESEND_API_KEY)
    : null;

export async function sendCitizenEmailVerificationCode(
  email: string,
  code: string,
) {
  if (!resendClient) {
    if (
      env.NODE_ENV === "development" &&
      env.MAIL_TRANSPORT === "noop"
    ) {
      console.log("\n========== VERIFICAÇÃO DE E-MAIL (DEV) ==========");
      console.log("E-mail:", email);
      console.log("Código:", code);
      console.log("================================================\n");
    }

    return;
  }

  const subject = "Seu código de verificação | Urbanize";

  const text = [
    "URBANIZE",
    "Cidadania que transforma.",
    "",
    "Confirme seu e-mail",
    "",
    "Recebemos uma solicitação para criar sua conta de cidadão no Urbanize.",
    "",
    `Seu código de verificação: ${code}`,
    "",
    "Este código expira em 10 minutos.",
    "",
    "Por segurança, nunca compartilhe este código. O Urbanize não solicitará esse dado por telefone, mensagem ou redes sociais.",
    "",
    "Se você não realizou este cadastro, ignore este e-mail.",
    "",
    "Urbanize — Gestão urbana mais próxima do cidadão.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="supported-color-schemes" content="light">
    <title>Confirme seu e-mail no Urbanize</title>

    <style>
      @media only screen and (max-width: 620px) {
        .email-shell {
          padding: 16px 10px !important;
        }

        .email-card {
          border-radius: 18px !important;
        }

        .email-header {
          padding: 26px 22px !important;
        }

        .email-content {
          padding: 30px 22px 26px !important;
        }

        .verification-code {
          font-size: 34px !important;
          letter-spacing: 8px !important;
          padding-left: 8px !important;
        }

        .email-footer {
          padding: 22px !important;
        }
      }
    </style>
  </head>

  <body style="margin:0;padding:0;background-color:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif;">
    <div
      style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;"
    >
      Seu código para confirmar o cadastro no Urbanize expira em 10 minutos.
    </div>

    <table
      role="presentation"
      width="100%"
      cellspacing="0"
      cellpadding="0"
      border="0"
      style="width:100%;background-color:#f3f8f4;"
    >
      <tr>
        <td
          align="center"
          class="email-shell"
          style="padding:40px 16px;"
        >
          <table
            role="presentation"
            width="100%"
            cellspacing="0"
            cellpadding="0"
            border="0"
            class="email-card"
            style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #d9e7dc;border-radius:24px;box-shadow:0 12px 32px rgba(16,32,22,0.10);overflow:hidden;"
          >
            <tr>
              <td
                class="email-header"
                style="background-color:#15803d;padding:32px 36px;"
              >
                <table
                  role="presentation"
                  width="100%"
                  cellspacing="0"
                  cellpadding="0"
                  border="0"
                >
                  <tr>
                    <td valign="middle">
                      <div
                        style="color:#ffffff;font-size:28px;font-weight:800;line-height:1.1;letter-spacing:-0.5px;"
                      >
                        Urbanize
                      </div>

                      <div
                        style="color:#dcfce7;font-size:13px;font-weight:600;line-height:1.5;margin-top:6px;letter-spacing:0.2px;"
                      >
                        Cidadania que transforma
                      </div>
                    </td>

                    <td
                      align="right"
                      valign="middle"
                      width="64"
                    >
                      <div
                        style="display:inline-block;width:52px;height:52px;border:1px solid rgba(255,255,255,0.35);border-radius:16px;background-color:rgba(255,255,255,0.14);color:#ffffff;font-size:27px;font-weight:800;line-height:52px;text-align:center;"
                      >
                        U
                      </div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td
                class="email-content"
                style="padding:38px 36px 32px;"
              >
                <div
                  style="display:inline-block;margin-bottom:16px;padding:7px 11px;border-radius:999px;background-color:#dcfce7;color:#166534;font-size:11px;font-weight:800;line-height:1;letter-spacing:0.8px;text-transform:uppercase;"
                >
                  Verificação de e-mail
                </div>

                <h1
                  style="margin:0 0 14px;color:#102016;font-size:28px;font-weight:800;line-height:1.25;letter-spacing:-0.4px;"
                >
                  Confirme seu e-mail
                </h1>

                <p
                  style="margin:0 0 26px;color:#647067;font-size:16px;line-height:1.65;"
                >
                  Recebemos uma solicitação para criar sua conta de cidadão.
                  Digite o código abaixo no aplicativo Urbanize para continuar.
                </p>

                <table
                  role="presentation"
                  width="100%"
                  cellspacing="0"
                  cellpadding="0"
                  border="0"
                  style="width:100%;margin:0 0 18px;background-color:#f0fdf4;border:1px solid #86efac;border-radius:16px;"
                >
                  <tr>
                    <td
                      align="center"
                      class="verification-code"
                      style="padding:24px 12px 24px 24px;color:#166534;font-family:'Courier New',Courier,monospace;font-size:40px;font-weight:800;line-height:1;letter-spacing:12px;"
                    >
                      ${code}
                    </td>
                  </tr>
                </table>

                <table
                  role="presentation"
                  width="100%"
                  cellspacing="0"
                  cellpadding="0"
                  border="0"
                  style="width:100%;margin-bottom:28px;"
                >
                  <tr>
                    <td align="center">
                      <span
                        style="display:inline-block;padding:8px 13px;border-radius:999px;background-color:#f7faf7;color:#166534;font-size:13px;font-weight:700;line-height:1.3;"
                      >
                        Válido por 10 minutos
                      </span>
                    </td>
                  </tr>
                </table>

                <table
                  role="presentation"
                  width="100%"
                  cellspacing="0"
                  cellpadding="0"
                  border="0"
                  style="width:100%;background-color:#f7faf7;border-left:4px solid #15803d;border-radius:12px;"
                >
                  <tr>
                    <td style="padding:16px 18px;">
                      <div
                        style="margin-bottom:5px;color:#102016;font-size:14px;font-weight:800;line-height:1.4;"
                      >
                        Proteja sua conta
                      </div>

                      <div
                        style="color:#647067;font-size:13px;line-height:1.6;"
                      >
                        Nunca compartilhe este código. O Urbanize não solicitará
                        esse dado por telefone, mensagem ou redes sociais.
                      </div>
                    </td>
                  </tr>
                </table>

                <p
                  style="margin:24px 0 0;color:#647067;font-size:13px;line-height:1.6;"
                >
                  Se você não realizou este cadastro, pode ignorar este e-mail
                  com segurança.
                </p>
              </td>
            </tr>

            <tr>
              <td
                class="email-footer"
                style="padding:24px 36px;background-color:#f7faf7;border-top:1px solid #d9e7dc;text-align:center;"
              >
                <div
                  style="margin-bottom:5px;color:#166534;font-size:13px;font-weight:800;line-height:1.5;"
                >
                  Urbanize
                </div>

                <div
                  style="color:#647067;font-size:12px;line-height:1.6;"
                >
                  Gestão urbana mais próxima do cidadão.
                  <br>
                  Esta é uma mensagem automática. Não responda a este e-mail.
                </div>
              </td>
            </tr>
          </table>

          <div
            style="max-width:600px;margin:18px auto 0;color:#829086;font-size:11px;line-height:1.5;text-align:center;"
          >
            Enviado com segurança pelo Urbanize.
          </div>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [email],
    subject,
    text,
    html,
  });

  if (error) {
    console.error("[Mail] Falha no envio pelo Resend", {
      name: error.name,
      message: error.message,
    });

    throw new Error(
      "Falha ao enviar o código de verificação",
    );
  }
}

export async function sendCitizenEmailChangeCode(
  email: string,
  code: string,
  interfaceName: "aplicativo" | "painel" = "aplicativo",
) {
  if (!resendClient) {
    return;
  }

  const subject =
    "Confirme seu novo e-mail | Urbanize";

  const text = [
    "URBANIZE",
    "Cidadania que transforma.",
    "",
    "Confirme seu novo e-mail",
    "",
    "Recebemos uma solicitação para alterar o e-mail da sua conta Urbanize.",
    "",
    `Seu código de confirmação: ${code}`,
    "",
    "Este código expira em 10 minutos.",
    "",
    "Por segurança, nunca compartilhe este código.",
    "",
    "Se você não solicitou esta alteração, ignore este e-mail. O e-mail atual da conta permanecerá inalterado.",
    "",
    "Urbanize — Gestão urbana mais próxima do cidadão.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>Confirme seu novo e-mail no Urbanize</title>
  </head>

  <body style="margin:0;padding:0;background-color:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      Seu código para confirmar o novo e-mail no Urbanize expira em 10 minutos.
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background-color:#f3f8f4;">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #d9e7dc;border-radius:24px;overflow:hidden;">
            <tr>
              <td style="background-color:#15803d;padding:32px 36px;color:#ffffff;">
                <div style="font-size:28px;font-weight:800;line-height:1.1;">
                  Urbanize
                </div>
                <div style="margin-top:6px;color:#dcfce7;font-size:13px;font-weight:600;">
                  Cidadania que transforma
                </div>
              </td>
            </tr>

            <tr>
              <td style="padding:38px 36px 32px;">
                <div style="display:inline-block;margin-bottom:16px;padding:7px 11px;border-radius:999px;background-color:#dcfce7;color:#166534;font-size:11px;font-weight:800;text-transform:uppercase;">
                  Segurança da conta
                </div>

                <h1 style="margin:0 0 14px;color:#102016;font-size:28px;font-weight:800;line-height:1.25;">
                  Confirme seu novo e-mail
                </h1>

                <p style="margin:0 0 26px;color:#647067;font-size:16px;line-height:1.65;">
                  Recebemos uma solicitação para alterar o e-mail da sua conta.
                  Digite este código no ${interfaceName} Urbanize para confirmar a troca.
                </p>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;margin-bottom:18px;background-color:#f0fdf4;border:1px solid #86efac;border-radius:16px;">
                  <tr>
                    <td align="center" style="padding:24px 12px 24px 24px;color:#166534;font-family:'Courier New',Courier,monospace;font-size:40px;font-weight:800;line-height:1;letter-spacing:12px;">
                      ${code}
                    </td>
                  </tr>
                </table>

                <p style="margin:0 0 24px;color:#166534;font-size:13px;font-weight:700;text-align:center;">
                  Válido por 10 minutos
                </p>

                <div style="padding:16px 18px;background-color:#f7faf7;border-left:4px solid #15803d;border-radius:12px;color:#647067;font-size:13px;line-height:1.6;">
                  Nunca compartilhe este código. Se você não solicitou esta
                  alteração, ignore esta mensagem; o e-mail atual da conta
                  permanecerá inalterado.
                </div>
              </td>
            </tr>

            <tr>
              <td style="padding:24px 36px;background-color:#f7faf7;border-top:1px solid #d9e7dc;text-align:center;color:#647067;font-size:12px;line-height:1.6;">
                <strong style="color:#166534;">Urbanize</strong>
                <br>
                Gestão urbana mais próxima do cidadão.
                <br>
                Esta é uma mensagem automática. Não responda.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [email],
    subject,
    text,
    html,
  });

  if (error) {
    console.error(
      "[Mail] Falha no envio do código de alteração de e-mail",
      {
        name: error.name,
        message: error.message,
      },
    );

    throw new Error(
      "Falha ao enviar o código de alteração de e-mail",
    );
  }
}

export async function sendStaffCurrentEmailChangeCode(email: string, code: string) {
  if (!resendClient) return;

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [email],
    subject: "Confirme a troca de e-mail no endereço atual | Urbanize",
    text: [
      "Recebemos uma solicitação para alterar o e-mail do seu acesso ao painel Urbanize.",
      `Código do e-mail atual: ${code}`,
      "Digite este código no painel em até 10 minutos, junto com o código do novo endereço.",
      "Se você não solicitou a troca, ignore a mensagem e informe ao administrador da sua conta.",
    ].join("\n\n"),
  });
  if (error) throw new Error("Falha no envio do código para o e-mail atual");
}

export async function sendCitizenSocialAccountLinkCode(
  email: string,
  code: string,
  providerName: "Google" | "Apple" = "Google",
) {
  if (!resendClient) {
    return;
  }

  const subject =
    `Confirme o vínculo com o ${providerName} | Urbanize`;

  const text = [
    "URBANIZE",
    "Cidadania que transforma.",
    "",
    `Confirme o login com ${providerName}`,
    "",
    `Recebemos uma solicitação para vincular sua conta Urbanize ao ${providerName}.`,
    "",
    `Seu código de confirmação: ${code}`,
    "",
    "Este código expira em 10 minutos.",
    "",
    "Por segurança, nunca compartilhe este código.",
    "",
    "Se você não realizou esta solicitação, ignore este e-mail. Sua conta permanecerá inalterada.",
    "",
    "Urbanize — Gestão urbana mais próxima do cidadão.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>Confirme o login com ${providerName} no Urbanize</title>
  </head>

  <body style="margin:0;padding:0;background-color:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      Seu código para vincular o ${providerName} ao Urbanize expira em 10 minutos.
    </div>

    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background-color:#f3f8f4;">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #d9e7dc;border-radius:24px;overflow:hidden;">
            <tr>
              <td style="background-color:#15803d;padding:32px 36px;color:#ffffff;">
                <div style="font-size:28px;font-weight:800;line-height:1.1;">
                  Urbanize
                </div>
                <div style="margin-top:6px;color:#dcfce7;font-size:13px;font-weight:600;">
                  Cidadania que transforma
                </div>
              </td>
            </tr>

            <tr>
              <td style="padding:38px 36px 32px;">
                <div style="display:inline-block;margin-bottom:16px;padding:7px 11px;border-radius:999px;background-color:#dcfce7;color:#166534;font-size:11px;font-weight:800;text-transform:uppercase;">
                  Segurança da conta
                </div>

                <h1 style="margin:0 0 14px;color:#102016;font-size:28px;font-weight:800;line-height:1.25;">
                  Confirme o login com ${providerName}
                </h1>

                <p style="margin:0 0 26px;color:#647067;font-size:16px;line-height:1.65;">
                  Digite este código no aplicativo Urbanize para vincular sua
                  conta existente ao ${providerName}.
                </p>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;margin-bottom:18px;background-color:#f0fdf4;border:1px solid #86efac;border-radius:16px;">
                  <tr>
                    <td align="center" style="padding:24px 12px 24px 24px;color:#166534;font-family:'Courier New',Courier,monospace;font-size:40px;font-weight:800;line-height:1;letter-spacing:12px;">
                      ${code}
                    </td>
                  </tr>
                </table>

                <p style="margin:0 0 24px;color:#166534;font-size:13px;font-weight:700;text-align:center;">
                  Válido por 10 minutos
                </p>

                <div style="padding:16px 18px;background-color:#f7faf7;border-left:4px solid #15803d;border-radius:12px;color:#647067;font-size:13px;line-height:1.6;">
                  Nunca compartilhe este código. Se você não solicitou a
                  vinculação, ignore esta mensagem; sua conta permanecerá
                  inalterada.
                </div>
              </td>
            </tr>

            <tr>
              <td style="padding:24px 36px;background-color:#f7faf7;border-top:1px solid #d9e7dc;text-align:center;color:#647067;font-size:12px;line-height:1.6;">
                <strong style="color:#166534;">Urbanize</strong>
                <br>
                Gestão urbana mais próxima do cidadão.
                <br>
                Esta é uma mensagem automática. Não responda.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [email],
    subject,
    text,
    html,
  });

  if (error) {
    console.error(
      "[Mail] Falha no envio do código de vínculo social",
      {
        provider: providerName,
        name: error.name,
        message: error.message,
      },
    );

    throw new Error(
      `Falha ao enviar o código de vínculo ${providerName}`,
    );
  }
}

export const sendCitizenGoogleAccountLinkCode = sendCitizenSocialAccountLinkCode;

export async function sendPasswordRecoveryCode(
  email: string,
  code: string,
) {
  if (!resendClient) {
    return;
  }

  const subject =
    "Código para redefinir sua senha | Urbanize";

  const text = [
    "URBANIZE",
    "Cidadania que transforma.",
    "",
    "Redefinição de senha",
    "",
    "Recebemos uma solicitação para redefinir a senha da sua conta Urbanize.",
    "",
    `Seu código de recuperação: ${code}`,
    "",
    "Este código expira em 10 minutos.",
    "",
    "Por segurança, nunca compartilhe este código. O Urbanize não solicitará esse dado por telefone, mensagem ou redes sociais.",
    "",
    "Se você não solicitou a redefinição de senha, ignore este e-mail. Sua senha continuará a mesma.",
    "",
    "Urbanize — Gestão urbana mais próxima do cidadão.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>Redefinição de senha | Urbanize</title>
  </head>

  <body style="margin:0;padding:0;background-color:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif;">
    <div
      style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;"
    >
      Seu código para redefinir a senha do Urbanize expira em 10 minutos.
    </div>

    <table
      role="presentation"
      width="100%"
      cellspacing="0"
      cellpadding="0"
      border="0"
      style="width:100%;background-color:#f3f8f4;"
    >
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table
            role="presentation"
            width="100%"
            cellspacing="0"
            cellpadding="0"
            border="0"
            style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid #d9e7dc;border-radius:24px;overflow:hidden;"
          >
            <tr>
              <td style="background-color:#15803d;padding:32px 36px;">
                <div
                  style="color:#ffffff;font-size:28px;font-weight:800;line-height:1.1;"
                >
                  Urbanize
                </div>

                <div
                  style="color:#dcfce7;font-size:13px;font-weight:600;line-height:1.5;margin-top:6px;"
                >
                  Cidadania que transforma
                </div>
              </td>
            </tr>

            <tr>
              <td style="padding:38px 36px 32px;">
                <div
                  style="display:inline-block;margin-bottom:16px;padding:7px 11px;border-radius:999px;background-color:#dcfce7;color:#166534;font-size:11px;font-weight:800;text-transform:uppercase;"
                >
                  Segurança da conta
                </div>

                <h1
                  style="margin:0 0 14px;color:#102016;font-size:28px;font-weight:800;line-height:1.25;"
                >
                  Redefina sua senha
                </h1>

                <p
                  style="margin:0 0 26px;color:#647067;font-size:16px;line-height:1.65;"
                >
                  Recebemos uma solicitação para redefinir a senha da sua
                  conta Urbanize. Digite o código abaixo para continuar.
                </p>

                <table
                  role="presentation"
                  width="100%"
                  cellspacing="0"
                  cellpadding="0"
                  border="0"
                  style="width:100%;margin-bottom:18px;background-color:#f0fdf4;border:1px solid #86efac;border-radius:16px;"
                >
                  <tr>
                    <td
                      align="center"
                      style="padding:24px 12px 24px 24px;color:#166534;font-family:'Courier New',Courier,monospace;font-size:40px;font-weight:800;line-height:1;letter-spacing:12px;"
                    >
                      ${code}
                    </td>
                  </tr>
                </table>

                <p
                  style="margin:0 0 24px;color:#166534;font-size:13px;font-weight:700;text-align:center;"
                >
                  Válido por 10 minutos
                </p>

                <div
                  style="padding:16px 18px;background-color:#f7faf7;border-left:4px solid #15803d;border-radius:12px;color:#647067;font-size:13px;line-height:1.6;"
                >
                  Nunca compartilhe este código. O Urbanize não solicitará
                  esse dado por telefone, mensagem ou redes sociais.
                </div>

                <p
                  style="margin:24px 0 0;color:#647067;font-size:13px;line-height:1.6;"
                >
                  Se você não solicitou a redefinição de senha, ignore este
                  e-mail. Sua senha continuará a mesma.
                </p>
              </td>
            </tr>

            <tr>
              <td
                style="padding:24px 36px;background-color:#f7faf7;border-top:1px solid #d9e7dc;text-align:center;"
              >
                <div
                  style="color:#647067;font-size:12px;line-height:1.6;"
                >
                  Urbanize — Gestão urbana mais próxima do cidadão.
                  <br>
                  Esta é uma mensagem automática. Não responda a este e-mail.
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [email],
    subject,
    text,
    html,
  });

  if (error) {
    console.error(
      "[Mail] Falha no envio do código de recuperação",
      {
        name: error.name,
        message: error.message,
      },
    );

    throw new Error(
      "Falha ao enviar o código de recuperação de senha",
    );
  }
}

export async function sendPasswordChangedNotification(
  email: string,
) {
  if (!resendClient) {
    return;
  }

  const subject = "Sua senha foi alterada | Urbanize";

  const text = [
    "URBANIZE",
    "Cidadania que transforma.",
    "",
    "Sua senha foi alterada",
    "",
    "A senha da sua conta Urbanize foi redefinida com sucesso.",
    "",
    "Por segurança, todas as sessões anteriores foram encerradas.",
    "",
    "Se foi você quem realizou essa alteração, nenhuma ação adicional é necessária.",
    "",
    "Se você não reconhece essa alteração, entre em contato com o suporte do Urbanize imediatamente.",
    "",
    "Urbanize — Gestão urbana mais próxima do cidadão.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Sua senha foi alterada | Urbanize</title>
  </head>

  <body style="margin:0;padding:0;background-color:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif;">
    <table
      role="presentation"
      width="100%"
      cellspacing="0"
      cellpadding="0"
      border="0"
      style="width:100%;background-color:#f3f8f4;"
    >
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table
            role="presentation"
            width="100%"
            cellspacing="0"
            cellpadding="0"
            border="0"
            style="width:100%;max-width:600px;background:#ffffff;border:1px solid #d9e7dc;border-radius:24px;overflow:hidden;"
          >
            <tr>
              <td style="background:#15803d;padding:32px 36px;">
                <div style="color:#ffffff;font-size:28px;font-weight:800;">
                  Urbanize
                </div>

                <div style="color:#dcfce7;font-size:13px;font-weight:600;margin-top:6px;">
                  Cidadania que transforma
                </div>
              </td>
            </tr>

            <tr>
              <td style="padding:38px 36px 32px;">
                <h1 style="margin:0 0 16px;font-size:28px;color:#102016;">
                  Sua senha foi alterada
                </h1>

                <p style="margin:0 0 18px;color:#647067;font-size:16px;line-height:1.65;">
                  A senha da sua conta Urbanize foi redefinida com sucesso.
                </p>

                <div
                  style="padding:16px 18px;background:#f0fdf4;border-left:4px solid #15803d;border-radius:12px;color:#166534;font-size:14px;line-height:1.6;"
                >
                  Por segurança, todas as sessões anteriores da sua conta
                  foram encerradas.
                </div>

                <p style="margin:24px 0 0;color:#647067;font-size:13px;line-height:1.6;">
                  Se foi você quem realizou essa alteração, nenhuma ação
                  adicional é necessária.
                </p>

                <p style="margin:16px 0 0;color:#647067;font-size:13px;line-height:1.6;">
                  Se você não reconhece essa alteração, entre em contato
                  com o suporte do Urbanize imediatamente.
                </p>
              </td>
            </tr>

            <tr>
              <td
                style="padding:24px 36px;background:#f7faf7;border-top:1px solid #d9e7dc;text-align:center;color:#647067;font-size:12px;line-height:1.6;"
              >
                Urbanize — Gestão urbana mais próxima do cidadão.
                <br>
                Esta é uma mensagem automática. Não responda a este e-mail.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [email],
    subject,
    text,
    html,
  });

  if (error) {
    console.error(
      "[Mail] Falha no envio da notificação de senha alterada",
      {
        name: error.name,
        message: error.message,
      },
    );

    throw new Error(
      "Falha ao enviar notificação de senha alterada",
    );
  }
}
