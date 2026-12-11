import { z } from "zod";
import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import { Request, Response } from 'express';
import { UserRole } from '@prisma/client';
import {
  createManagerSchema,
  createExecutorSchema,
  createDepartmentManagerSchema
} from '../validators/managerValidator';
import {
  listUsersQuerySchema,
  resetUserPasswordSchema,
  updateUserRoleSchema,
  updateUserSchema,
  updateUserStatusSchema,
  userIdParamSchema,
} from "../validators/userValidator";

import {
  createManagerService,
  createExecutorService,
  createDepartmentManagerService,
  listUsersService,
  updateUserRoleService,
  updateUserStatusService,
  updateUserService,
  resetUserPasswordService,
  updateExecutorStatusService,
  updateExecutorService,
  updateDepartmentManagerStatusService,
} from '../services/userService';

import { departmentIdParamSchema } from "../validators/departmentValidator";

export async function createManager(request: Request, response: Response) {
  const body = createManagerSchema.parse(request.body);

  const manager = await createManagerService(body);

  return response.status(201).json(manager);
}

export async function createDepartmentManager(
  request: Request,
  response: Response,
) {
  const { id: departmentId } = departmentIdParamSchema.parse(request.params);
  const body = createDepartmentManagerSchema.parse(request.body);

  const municipalityId = request.user.role === "ADMIN"
    ? (await prisma.department.findUnique({ where: { id: departmentId }, select: { municipalityId: true } }))?.municipalityId
    : request.user.municipalityId;
  if (!municipalityId) throw new AppError(404, "Secretaria não encontrada no município.");

  const departmentManager = await createDepartmentManagerService({
    ...body, managerMunicipalityId: municipalityId, departmentId,
  });

  return response.status(201).json(departmentManager);
}

export async function createExecutor(request: Request, response: Response) {
  const body = request.user.role === "ADMIN"
    ? createExecutorSchema.extend({ departmentId: z.uuid() }).parse(request.body)
    : createExecutorSchema.parse(request.body);

  let municipalityId = request.user.municipalityId;
  let departmentId = request.user.departmentId;
  if (request.user.role === "ADMIN") {
    departmentId = z.uuid().parse(request.body?.departmentId);
    municipalityId = (await prisma.department.findUnique({
      where: { id: departmentId }, select: { municipalityId: true },
    }))?.municipalityId;
  }
  if (!municipalityId || !departmentId) throw new AppError(404, "Secretaria não encontrada.");

  const executor = await createExecutorService({
    ...body, departmentManagerMunicipalityId: municipalityId, departmentManagerDepartmentId: departmentId,
  });

  return response.status(201).json(executor);
}

export async function listExecutorsController(
  req: Request,
  res: Response,
) {
  const municipalityId = req.user.municipalityId;
  const departmentId = req.user.departmentId;
  const loggedUserRole = req.user.role as UserRole;

  if (!municipalityId) {
    throw new Error("Usuário não está vinculado a nenhum município");
  }

  if (
    loggedUserRole === UserRole.DEPARTMENT_MANAGER &&
    !departmentId
  ) {
    throw new Error("Responsável não está vinculado a nenhuma secretaria");
  }

  const query = listUsersQuerySchema.parse(req.query);

  const result = await listUsersService({
    page: query.page,
    limit: query.limit,
    search: query.search,
    role: UserRole.EXECUTOR,
    municipalityId,
    departmentId:
      loggedUserRole === UserRole.DEPARTMENT_MANAGER
        ? departmentId
        : undefined,
    isActive: query.isActive,
  });

  return res.json(result);
}

export async function updateExecutorStatusController(
  req: Request,
  res: Response,
) {
  const { userId } = userIdParamSchema.parse(req.params);
  const { isActive } = updateUserStatusSchema.parse(req.body);

  if (!req.user.municipalityId) {
    throw new Error("Usuário não está vinculado a nenhum município");
  }

  const updatedExecutor = await updateExecutorStatusService({
    userId,
    isActive,
    requesterId: req.user.id,
    requesterRole: req.user.role as UserRole,
    requesterMunicipalityId: req.user.municipalityId,
    requesterDepartmentId: req.user.departmentId,
  });

  return res.json(updatedExecutor);
}

export async function updateDepartmentManagerStatusController(
  req: Request,
  res: Response,
) {
  const { userId } = userIdParamSchema.parse(req.params);
  const { isActive } = updateUserStatusSchema.parse(req.body);

  if (!req.user.municipalityId) {
    throw new Error("Gestor não está vinculado a nenhum município");
  }

  const updatedDepartmentManager =
    await updateDepartmentManagerStatusService({
      userId,
      isActive,
      requesterId: req.user.id,
      requesterRole: req.user.role as UserRole,
      requesterMunicipalityId: req.user.municipalityId,
    });

  return res.json(updatedDepartmentManager);
}

export async function listUsersController(req: Request, res: Response) {
  const query = listUsersQuerySchema.parse(req.query);

  const loggedUserRole = req.user?.role;
  const loggedUserMunicipalityId = req.user?.municipalityId;

  if (loggedUserRole === "MANAGER" && !loggedUserMunicipalityId) {
    throw new Error("Gestor não está vinculado a nenhum município");
  }

  const managerRoles: UserRole[] = [
    UserRole.CITIZEN,
    UserRole.DEPARTMENT_MANAGER,
    UserRole.EXECUTOR,
  ];

  const result = await listUsersService({
    page: query.page,
    limit: query.limit,
    search: query.search,
    role: loggedUserRole === "ADMIN" ? query.role : undefined,
    roles: loggedUserRole === "MANAGER"
      ? managerRoles.filter((role) => !query.role || query.role === role)
      : undefined,

    municipalityId:
      loggedUserRole === "MANAGER"
        ? loggedUserMunicipalityId
        : query.municipalityId,
    municipalityFolder: loggedUserRole === "ADMIN" ? query.municipalityFolder : undefined,

    isActive: query.isActive,
  });

  return res.json(result);
}

export async function updateUserRoleController(req: Request, res: Response) {
  const { userId } = userIdParamSchema.parse(req.params);
  const { role } = updateUserRoleSchema.parse(req.body);

  const updatedUser = await updateUserRoleService({
    userId: String(userId),
    role: role as UserRole,
    adminId: String(req.user?.id),
  });

  return res.json(updatedUser);
}

export async function updateUserStatusController(req: Request, res: Response) {
  const { userId } = userIdParamSchema.parse(req.params);
  const { isActive } = updateUserStatusSchema.parse(req.body);

  const updatedUser = await updateUserStatusService({
    userId: String(userId),
    isActive,
    adminId: String(req.user?.id),
  });

  return res.json(updatedUser);
}

export async function updateUserController(req: Request, res: Response) {
  const { userId } = userIdParamSchema.parse(req.params);
  const body = updateUserSchema.parse(req.body);

  const updatedUser = await updateUserService({
    userId: String(userId),
    adminId: String(req.user?.id),
    requesterRole: req.user?.role as UserRole,
    requesterMunicipalityId: req.user?.municipalityId,
    ...body,
  });

  return res.json(updatedUser);
}

export async function resetUserPasswordController(req: Request, res: Response) {
  const { userId } = userIdParamSchema.parse(req.params);
  const body = resetUserPasswordSchema.parse(req.body);

  const updatedUser = await resetUserPasswordService({
    userId: String(userId),
    adminId: String(req.user?.id),
    newPassword: body.newPassword,
  });

  return res.json(updatedUser);
}

export async function updateExecutorController(
  req: Request,
  res: Response,
) {
  const { userId } = userIdParamSchema.parse(req.params);
  const body = updateUserSchema.parse(req.body);

  if (!req.user?.municipalityId) {
    throw new Error("Gestor não está vinculado a nenhum município");
  }

  const updatedExecutor = await updateExecutorService({
    userId,
    managerId: String(req.user.id),
    managerMunicipalityId: req.user.municipalityId,
    name: body.name,
    phone: body.phone,
    birthDate: body.birthDate,
  });

  return res.json(updatedExecutor);
}

export async function getAdminUserAddressController(req: Request, res: Response) {
  const { userId } = userIdParamSchema.parse(req.params);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      citizenAddress: {
        select: {
          street: true,
          number: true,
          noNumber: true,
          complement: true,
          noComplement: true,
          district: true,
          city: true,
          state: true,
          zipCode: true,
        },
      },
    },
  });
  if (!user) throw new AppError(404, "Usuário não encontrado.");
  return res.set("Cache-Control", "no-store").json({ address: user.citizenAddress });
}
