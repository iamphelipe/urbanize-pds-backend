import type { Request } from "express";

type SecurityEvent =
  | "anonymous_protected_route_attempt"
  | "invalid_access_token"
  | "expired_access_token"
  | "forbidden_role_access"
  | "rate_limit_triggered"
  | "invalid_refresh_attempt";

type SecurityLogDetails = Record<
  string,
  string | number | boolean | null | undefined
>;

function getClientIp(request: Request) {
  return request.ip || request.socket.remoteAddress || "unknown";
}

export function logSecurityEvent(
  event: SecurityEvent,
  request: Request,
  details: SecurityLogDetails = {},
) {
  const sanitizedDetails = Object.fromEntries(
    Object.entries(details).filter(([, value]) => value !== undefined),
  );

  console.warn(
    JSON.stringify({
      event,
      method: request.method,
      path: request.path,
      ip: getClientIp(request),
      userId: request.user?.id,
      role: request.user?.role,
      ...sanitizedDetails,
    }),
  );
}
