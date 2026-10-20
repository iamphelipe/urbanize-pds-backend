import { Request, Response } from "express";

import {
  createMunicipality,
  listMunicipalities,
  checkMunicipalityAvailability,
  findMunicipalityById,
  updateMunicipality,
  deleteMunicipality,
} from "../services/municipalityService";

import {
  createMunicipalitySchema,
  updateMunicipalitySchema,
  listMunicipalitiesQuerySchema,
  municipalityAvailabilityQuerySchema,
  municipalityIdParamSchema,
} from "../validators/municipalityValidator";

async function create(request: Request, response: Response) {
  const body = createMunicipalitySchema.parse(request.body);

  const municipality = await createMunicipality(body);

  return response.status(201).json(municipality);
}

async function list(request: Request, response: Response) {
  const query = listMunicipalitiesQuerySchema.parse(request.query);

  const municipalities = await listMunicipalities({
    page: query.page,
    limit: query.limit,
    search: query.search,
    status: query.status,
  });

  return response.json(municipalities);
}

async function availability(request: Request, response: Response) {
  const query = municipalityAvailabilityQuerySchema.parse(request.query);

  const result = await checkMunicipalityAvailability({
    city: query.city,
    state: query.state,
  });

  return response.json(result);
}

async function findById(request: Request, response: Response) {
  const { id } = municipalityIdParamSchema.parse(request.params);

  const municipality = await findMunicipalityById(id);

  return response.json(municipality);
}

async function update(request: Request, response: Response) {
  const { id } = municipalityIdParamSchema.parse(request.params);
  const body = updateMunicipalitySchema.parse(request.body);

  const municipality = await updateMunicipality(id, body);

  return response.json(municipality);
}

async function remove(request: Request, response: Response) {
  const { id } = municipalityIdParamSchema.parse(request.params);

  const municipality = await deleteMunicipality(id);

  return response.json(municipality);
}

export {
  create,
  list,
  availability,
  findById,
  update,
  remove,
};
