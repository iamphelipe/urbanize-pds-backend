import { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/AppError";
import { authenticateAccessToken } from "../services/accessTokenService";
import { logSecurityEvent } from "../utils/securityLog";

export async function authMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const authHeader = request.headers.authorization;

  if (!authHeader) {
    logSecurityEvent("anonymous_protected_route_attempt", request);

    return response.status(401).json({
      message: "Token não informado",
    });
  }

  const [type, token] = authHeader.split(" ");

  if (type !== "Bearer" || !token) {
    logSecurityEvent("invalid_access_token", request, {
      reason: "invalid_authorization_format",
    });

    return response.status(401).json({
      message: "Formato do token inválido",
    });
  }

  try {
    request.user = await authenticateAccessToken(token);

    return next();
  } catch (error) {
    const statusCode = error instanceof AppError ? error.statusCode : 401;
    const message = error instanceof AppError ? error.message : "Token inválido";

    logSecurityEvent(
      message === "Token expirado" ? "expired_access_token" : "invalid_access_token",
      request,
      {
        reason: message,
      },
    );

    return response.status(statusCode).json({ message });
  }
}
