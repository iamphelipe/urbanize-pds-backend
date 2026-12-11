import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";
import { Request, Response } from "express";

import {
  createDepartment,
  findDepartmentById,
  listAvailableServiceCategories,
  listDepartments,
  updateDepartment,
} from "../services/departmentService";

import {
  createDepartmentSchema,
  departmentIdParamSchema,
  listAvailableServiceCategoriesQuerySchema,
  listDepartmentsQuerySchema,
  updateDepartmentSchema,
} from "../validators/departmentValidator";

function getManagerMunicipalityId(request: Request) {
  const municipalityId = request.user.municipalityId;

  if (!municipalityId) {
    throw new Error("Gestor não está vinculado a nenhum município");
  }

  return municipalityId;
}

async function resolveDepartmentMunicipality(request: Request, id: string) {
  if (request.user.role !== "ADMIN") return getManagerMunicipalityId(request);
  const department = await prisma.department.findUnique({ where: { id }, select: { municipalityId: true } });
  if (!department) throw new AppError(404, "Secretaria não encontrada.");
  return department.municipalityId;
}

async function create(request: Request, response: Response) {
  const body = createDepartmentSchema.parse(request.body);
  const municipalityId = request.user.role === "ADMIN" ? body.municipalityId : getManagerMunicipalityId(request);
  if (!municipalityId) throw new AppError(400, "Selecione o município da secretaria.");

  const department = await createDepartment(municipalityId, body);

  return response.status(201).json(department);
}

async function list(request: Request, response: Response) {
  const query = listDepartmentsQuerySchema.parse(request.query);
  const municipalityId = request.user.role === "ADMIN" ? query.municipalityId : getManagerMunicipalityId(request);

  const departments = await listDepartments(municipalityId, {
    page: query.page,
    limit: query.limit,
    search: query.search,
    isActive: query.isActive,
  });

  return response.json(departments);
}

async function findById(request: Request, response: Response) {
  const { id } = departmentIdParamSchema.parse(request.params);
  const municipalityId = await resolveDepartmentMunicipality(request, id);

  const department = await findDepartmentById(municipalityId, id);

  return response.json(department);
}

async function update(request: Request, response: Response) {
  const { id } = departmentIdParamSchema.parse(request.params);
  const municipalityId = await resolveDepartmentMunicipality(request, id);
  const body = updateDepartmentSchema.parse(request.body);

  const department = await updateDepartment(municipalityId, id, body);

  return response.json(department);
}

async function listAvailableCategories(request: Request, response: Response) {
  const query = listAvailableServiceCategoriesQuerySchema.parse(request.query);
  const result = await listAvailableServiceCategories(query.city, query.state);

  return response.json(result);
}

export { create, list, findById, update, listAvailableCategories };
