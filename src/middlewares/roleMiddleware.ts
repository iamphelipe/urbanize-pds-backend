import { UserRole } from '@prisma/client';
import { NextFunction, Request, Response } from 'express';
import { logSecurityEvent } from '../utils/securityLog';

export function roleMiddleware(allowedRoles: UserRole[]) {
  return (request: Request, response: Response, next: NextFunction) => {
    const userRole = request.user.role as UserRole;

    if (!allowedRoles.includes(userRole)) {
      logSecurityEvent("forbidden_role_access", request, {
        requiredRoles: allowedRoles.join(","),
      });

      return response.status(403).json({
        message: 'Acesso negado',
      });
    }

    return next();
  };
}
