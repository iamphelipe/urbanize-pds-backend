import { Resend } from "resend";

import { env } from "../config/env";

const resendClient =
  env.MAIL_TRANSPORT === "resend"
    ? new Resend(env.RESEND_API_KEY)
    : null;

function formatDeletionDate(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(value);
}

function buildUrbanizeEmail(params: {
  preheader: string;
  badge: string;
  title: string;
  description: string;
  actionHtml: string;
  warning: string;
}) {
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>${params.title}</title>
  </head>
  <body style="margin:0;padding:0;background:#f3f8f4;color:#102016;font-family:Arial,Helvetica,sans-serif;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
      ${params.preheader}
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background:#f3f8f4;">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #d9e7dc;border-radius:24px;overflow:hidden;">
            <tr>
              <td style="background:#15803d;padding:30px 34px;">
                <div style="color:#ffffff;font-size:28px;font-weight:800;line-height:1.1;">Urbanize</div>
                <div style="color:#dcfce7;font-size:13px;font-weight:600;line-height:1.5;margin-top:6px;">Cidadania que transforma</div>
              </td>
            </tr>
            <tr>
              <td style="padding:36px 34px 32px;">
                <div style="display:inline-block;margin-bottom:16px;padding:7px 11px;border-radius:999px;background:#fee2e2;color:#991b1b;font-size:11px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;">
                  ${params.badge}
                </div>
                <h1 style="margin:0 0 14px;color:#102016;font-size:28px;font-weight:800;line-height:1.25;">
                  ${params.title}
                </h1>
                <p style="margin:0 0 26px;color:#647067;font-size:16px;line-height:1.65;">
                  ${params.description}
                </p>
                ${params.actionHtml}
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;margin-top:28px;background:#fff7ed;border-left:4px solid #f97316;border-radius:12px;">
                  <tr>
                    <td style="padding:16px 18px;color:#7c2d12;font-size:13px;line-height:1.6;">
                      ${params.warning}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 34px;background:#f7faf7;border-top:1px solid #d9e7dc;text-align:center;color:#647067;font-size:12px;line-height:1.6;">
                <strong style="color:#166534;">Urbanize</strong><br>
                Gestão urbana mais próxima do cidadão.<br>
                Esta é uma mensagem automática. Não responda a este e-mail.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

async function sendMail(params: {
  email: string;
  subject: string;
  text: string;
  html: string;
  failureMessage: string;
}) {
  if (!resendClient) {
    return;
  }

  const { error } = await resendClient.emails.send({
    from: env.MAIL_FROM,
    to: [params.email],
    subject: params.subject,
    text: params.text,
    html: params.html,
  });

  if (error) {
    console.error("[Mail] Falha no envio pelo Resend", {
      name: error.name,
      message: error.message,
    });

    throw new Error(params.failureMessage);
  }
}

export async function sendCitizenAccountDeletionCode(
  email: string,
  code: string,
) {
  const subject = "Confirme a exclusão da sua conta | Urbanize";
  const text = [
    "URBANIZE",
    "",
    "Recebemos uma solicitação para excluir sua conta.",
    `Código de confirmação: ${code}`,
    "Este código expira em 10 minutos.",
    "",
    "Se você não solicitou a exclusão, ignore esta mensagem e mantenha sua conta protegida.",
  ].join("\n");

  const actionHtml = `
    <div style="padding:24px;text-align:center;background:#fef2f2;border:1px solid #fecaca;border-radius:16px;color:#991b1b;font-family:'Courier New',Courier,monospace;font-size:38px;font-weight:800;letter-spacing:10px;">
      ${code}
    </div>
    <div style="margin-top:12px;text-align:center;color:#647067;font-size:13px;font-weight:700;">
      Válido por 10 minutos
    </div>`;

  await sendMail({
    email,
    subject,
    text,
    html: buildUrbanizeEmail({
      preheader:
        "Use o código para confirmar a exclusão da sua conta Urbanize.",
      badge: "Exclusão de conta",
      title: "Confirme a exclusão da sua conta",
      description:
        "Digite o código abaixo no aplicativo. Sua conta ainda não foi bloqueada nem agendada para exclusão.",
      actionHtml,
      warning:
        "Nunca compartilhe este código. Se você não iniciou esta solicitação, ignore o e-mail.",
    }),
    failureMessage:
      "Falha ao enviar o código de exclusão da conta",
  });
}

export async function sendCitizenAccountDeletionScheduled(
  email: string,
  scheduledFor: Date,
  reactivationUrl: string,
) {
  const formattedDate = formatDeletionDate(scheduledFor);
  const subject = "Exclusão da conta agendada | Urbanize";
  const text = [
    "URBANIZE",
    "",
    "Sua conta foi bloqueada e a exclusão definitiva foi agendada.",
    `Data prevista: ${formattedDate}.`,
    "",
    "Para cancelar a exclusão e reativar sua conta, acesse:",
    reactivationUrl,
  ].join("\n");

  const actionHtml = `
    <div style="padding:18px;background:#f7faf7;border:1px solid #d9e7dc;border-radius:14px;text-align:center;">
      <div style="margin-bottom:16px;color:#102016;font-size:15px;font-weight:800;">
        Exclusão definitiva em ${formattedDate}
      </div>
      <a href="${reactivationUrl}" style="display:inline-block;padding:14px 22px;border-radius:12px;background:#15803d;color:#ffffff;font-size:15px;font-weight:800;text-decoration:none;">
        Reativar minha conta
      </a>
    </div>`;

  await sendMail({
    email,
    subject,
    text,
    html: buildUrbanizeEmail({
      preheader:
        "Sua conta Urbanize foi bloqueada e será excluída após o prazo de recuperação.",
      badge: "Exclusão agendada",
      title: "Sua conta está bloqueada",
      description:
        "Você tem 7 dias para recuperar a conta. Depois desse prazo, seus dados pessoais serão eliminados conforme a política de privacidade.",
      actionHtml,
      warning:
        "Abrir o link não reativa a conta automaticamente. A página solicitará uma confirmação final.",
    }),
    failureMessage:
      "Falha ao enviar o e-mail de exclusão agendada",
  });
}

export async function sendCitizenAccountReactivated(
  email: string,
) {
  const subject = "Sua conta foi reativada | Urbanize";
  const text = [
    "URBANIZE",
    "",
    "A exclusão foi cancelada e sua conta foi reativada.",
    "Você já pode entrar novamente no aplicativo.",
  ].join("\n");

  await sendMail({
    email,
    subject,
    text,
    html: buildUrbanizeEmail({
      preheader:
        "A exclusão foi cancelada e sua conta Urbanize foi reativada.",
      badge: "Conta reativada",
      title: "Sua conta foi reativada",
      description:
        "A exclusão definitiva foi cancelada. Você já pode entrar novamente no aplicativo Urbanize.",
      actionHtml: "",
      warning:
        "Se você não realizou esta reativação, entre em contato com o suporte do Urbanize.",
    }),
    failureMessage:
      "Falha ao enviar o e-mail de conta reativada",
  });
}
