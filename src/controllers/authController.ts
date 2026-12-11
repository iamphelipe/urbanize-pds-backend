import type { Request, Response } from "express";

import {
  getRefreshTokenClearCookieOptions,
  getRefreshTokenCookieName,
  getRefreshTokenCookieOptions,
  getRefreshTokenFromCookieHeader,
} from "../config/refreshTokenCookie";
import {
  loginUser,
  logoutUser,
  refreshUserSession,
  registerUser,
  resendCitizenEmailVerification,
  verifyCitizenEmailRegistration,
} from "../services/authService";

import {
  requestPasswordRecovery,
  resetPasswordWithRecovery,
  verifyPasswordRecoveryCode,
} from "../services/passwordRecoveryService";

import {
  completeGoogleRegistration,
  resendGoogleAccountLinkCode,
  startGoogleAuthentication,
  verifyGoogleAccountLink,
} from "../services/socialAuthService";
import {
  completeGoogleRegistrationSchema,
  googleAuthenticationSchema,
  loginSchema,
  mobileSessionSchema,
  registerSchema,
  resendCitizenEmailVerificationSchema,
  resendGoogleAccountLinkCodeSchema,
  verifyCitizenEmailSchema,
  verifyGoogleAccountLinkSchema,
} from "../validators/authValidator";

import {
  requestPasswordRecoverySchema,
  resetPasswordWithRecoverySchema,
  verifyPasswordRecoveryCodeSchema,
} from "../validators/passwordRecoveryValidator";
import { logSecurityEvent } from "../utils/securityLog";

const REFRESH_TOKEN_COOKIE_NAME = getRefreshTokenCookieName();

function setSessionNoStoreHeaders(response: Response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
}

async function register(request: Request, response: Response) {
  const data = registerSchema.parse(request.body);

  const user = await registerUser(data);

  return response.status(201).json(user);
}

async function verifyCitizenEmail(request: Request, response: Response) {
  const { email, code } = verifyCitizenEmailSchema.parse(request.body);

  const result = await verifyCitizenEmailRegistration(email, code);

  setSessionNoStoreHeaders(response);

  return response.json(result);
}

async function resendCitizenVerificationCode(
  request: Request,
  response: Response,
) {
  const { email } = resendCitizenEmailVerificationSchema.parse(request.body);

  const result = await resendCitizenEmailVerification(email);

  setSessionNoStoreHeaders(response);

  return response.json(result);
}

async function requestPasswordRecoveryController(
  request: Request,
  response: Response,
) {
  const { email } = requestPasswordRecoverySchema.parse(request.body);

  const result = await requestPasswordRecovery(email);

  setSessionNoStoreHeaders(response);

  return response.json(result);
}

async function verifyPasswordRecoveryCodeController(
  request: Request,
  response: Response,
) {
  const { email, code } = verifyPasswordRecoveryCodeSchema.parse(request.body);

  const result = await verifyPasswordRecoveryCode(email, code);

  setSessionNoStoreHeaders(response);

  return response.json(result);
}

async function resetPasswordWithRecoveryController(
  request: Request,
  response: Response,
) {
  const data = resetPasswordWithRecoverySchema.parse(request.body);

  const result = await resetPasswordWithRecovery({
    resetToken: data.resetToken,
    newPassword: data.newPassword,
  });

  setSessionNoStoreHeaders(response);

  return response.json(result);
}

async function login(request: Request, response: Response) {
  const data = loginSchema.parse(request.body);

  const result = await loginUser(data.email, data.password, true);
  if (result.passwordChangeRequired) {
    setSessionNoStoreHeaders(response);
    return response.json(result);
  }

  response.cookie(
    REFRESH_TOKEN_COOKIE_NAME,
    result.refreshToken,
    getRefreshTokenCookieOptions(),
  );

  const { refreshToken, passwordChangeRequired: _passwordChangeRequired, ...safeResult } = result;

  setSessionNoStoreHeaders(response);

  return response.json(safeResult);
}

async function mobileLogin(request: Request, response: Response) {
  const data = loginSchema.parse(request.body);

  const result = await loginUser(data.email, data.password);

  setSessionNoStoreHeaders(response);

  return response.json(result);
}

async function mobileGoogleAuthentication(
  request: Request,
  response: Response,
) {
  setSessionNoStoreHeaders(response);

  const { idToken } = googleAuthenticationSchema.parse(request.body);

  const result = await startGoogleAuthentication(idToken);

  const status = result.nextStep === "AUTHENTICATED" ? 200 : 202;

  return response.status(status).json(result);
}

async function completeMobileGoogleRegistration(
  request: Request,
  response: Response,
) {
  setSessionNoStoreHeaders(response);

  const data = completeGoogleRegistrationSchema.parse(request.body);

  const result = await completeGoogleRegistration(data);

  return response.status(201).json(result);
}

async function verifyMobileGoogleAccountLink(
  request: Request,
  response: Response,
) {
  setSessionNoStoreHeaders(response);

  const { continuationToken, code } = verifyGoogleAccountLinkSchema.parse(
    request.body,
  );

  const result = await verifyGoogleAccountLink(continuationToken, code);

  return response.json(result);
}

async function resendMobileGoogleAccountLinkCode(
  request: Request,
  response: Response,
) {
  setSessionNoStoreHeaders(response);

  const { continuationToken } = resendGoogleAccountLinkCodeSchema.parse(
    request.body,
  );

  const result = await resendGoogleAccountLinkCode(continuationToken);

  return response.json(result);
}

async function refresh(request: Request, response: Response) {
  const currentRefreshToken = getRefreshTokenFromCookieHeader(
    request.headers.cookie,
  );

  if (!currentRefreshToken) {
    logSecurityEvent("invalid_refresh_attempt", request, {
      reason: "missing_refresh_cookie",
    });

    response.clearCookie(
      REFRESH_TOKEN_COOKIE_NAME,
      getRefreshTokenClearCookieOptions(),
    );

    setSessionNoStoreHeaders(response);

    return response.status(401).json({
      message: "Sessão expirada. Faça login novamente.",
    });
  }

  try {
    const result = await refreshUserSession(currentRefreshToken);

    response.cookie(
      REFRESH_TOKEN_COOKIE_NAME,
      result.refreshToken,
      getRefreshTokenCookieOptions(),
    );

    const { refreshToken, ...safeResult } = result;

    setSessionNoStoreHeaders(response);

    return response.json(safeResult);
  } catch {
    logSecurityEvent("invalid_refresh_attempt", request, {
      reason: "invalid_or_expired_refresh_cookie",
    });

    response.clearCookie(
      REFRESH_TOKEN_COOKIE_NAME,
      getRefreshTokenClearCookieOptions(),
    );

    setSessionNoStoreHeaders(response);

    return response.status(401).json({
      message: "Sessão expirada. Faça login novamente.",
    });
  }
}

async function mobileRefresh(request: Request, response: Response) {
  const { refreshToken } = mobileSessionSchema.parse(request.body);

  try {
    const result = await refreshUserSession(refreshToken);

    setSessionNoStoreHeaders(response);

    return response.json(result);
  } catch {
    logSecurityEvent("invalid_refresh_attempt", request, {
      reason: "invalid_or_expired_mobile_refresh",
    });

    setSessionNoStoreHeaders(response);

    return response.status(401).json({
      message: "Sessão expirada. Faça login novamente.",
    });
  }
}

async function logout(request: Request, response: Response) {
  const currentRefreshToken = getRefreshTokenFromCookieHeader(
    request.headers.cookie,
  );

  await logoutUser(currentRefreshToken ?? undefined);

  response.clearCookie(
    REFRESH_TOKEN_COOKIE_NAME,
    getRefreshTokenClearCookieOptions(),
  );

  setSessionNoStoreHeaders(response);

  return response.status(204).send();
}

async function mobileLogout(request: Request, response: Response) {
  const { refreshToken } = mobileSessionSchema.parse(request.body);

  await logoutUser(refreshToken);

  setSessionNoStoreHeaders(response);

  return response.status(204).send();
}

export {
  register,
  login,
  mobileLogin,
  refresh,
  mobileRefresh,
  logout,
  mobileLogout,
  verifyCitizenEmail,
  resendCitizenVerificationCode,
  mobileGoogleAuthentication,
  completeMobileGoogleRegistration,
  verifyMobileGoogleAccountLink,
  resendMobileGoogleAccountLinkCode,
  requestPasswordRecoveryController,
  verifyPasswordRecoveryCodeController,
  resetPasswordWithRecoveryController,
};
