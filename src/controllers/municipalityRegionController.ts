import { Request, Response } from "express";

import {
  createMunicipalityRegion,
  findMunicipalityRegionById,
  listAvailableMunicipalityRegions,
  listMunicipalityRegions,
  updateMunicipalityRegion,
} from "../services/municipalityRegionService";

import {
  createMunicipalityRegionSchema,
  listAvailableMunicipalityRegionsQuerySchema,
  listMunicipalityRegionsQuerySchema,
  municipalityRegionIdParamSchema,
  updateMunicipalityRegionSchema,
} from "../validators/municipalityRegionValidator";

function getManagerMunicipalityId(request: Request) {
  const municipalityId = request.user.municipalityId;

  if (!municipalityId) {
    throw new Error("Gestor não está vinculado a nenhum município");
  }

  return municipalityId;
}

async function create(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const body = createMunicipalityRegionSchema.parse(request.body);

  const region = await createMunicipalityRegion(
    municipalityId,
    body,
  );

  return response.status(201).json(region);
}

async function list(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const query = listMunicipalityRegionsQuerySchema.parse(
    request.query,
  );

  const regions = await listMunicipalityRegions(
    municipalityId,
    {
      page: query.page,
      limit: query.limit,
      search: query.search,
      isActive: query.isActive,
    },
  );

  return response.json(regions);
}

async function findById(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);
  const { id } = municipalityRegionIdParamSchema.parse(
    request.params,
  );

  const region = await findMunicipalityRegionById(
    municipalityId,
    id,
  );

  return response.json(region);
}

async function update(request: Request, response: Response) {
  const municipalityId = getManagerMunicipalityId(request);

  const { id } = municipalityRegionIdParamSchema.parse(
    request.params,
  );

  const body = updateMunicipalityRegionSchema.parse(
    request.body,
  );

  const region = await updateMunicipalityRegion(
    municipalityId,
    id,
    body,
  );

  return response.json(region);
}

async function listAvailable(
  request: Request,
  response: Response,
) {
  const query =
    listAvailableMunicipalityRegionsQuerySchema.parse(
      request.query,
    );

  const result = await listAvailableMunicipalityRegions(
    query.city,
    query.state,
    query.district,
  );

  return response.json(result);
}

export {
  create,
  findById,
  list,
  listAvailable,
  update,
};