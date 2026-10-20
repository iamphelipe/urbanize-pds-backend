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

async function create(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const body = createDepartmentSchema.parse(request.body);

  const department = await createDepartment(municipalityId, body);

  return response.status(201).json(department);
}

async function list(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const query = listDepartmentsQuerySchema.parse(request.query);

  const departments = await listDepartments(municipalityId, {
    page: query.page,
    limit: query.limit,
    search: query.search,
    isActive: query.isActive,
  });

  return response.json(departments);
}

async function findById(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const { id } = departmentIdParamSchema.parse(request.params);

  const department = await findDepartmentById(municipalityId, id);

  return response.json(department);
}

async function update(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const { id } = departmentIdParamSchema.parse(request.params);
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
