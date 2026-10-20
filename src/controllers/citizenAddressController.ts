import { Request, Response } from "express";

import {
  getCitizenAddress,
  createCitizenAddress,
  updateCitizenAddress,
} from "../services/citizenAddressService";

import { citizenAddressSchema } from "../validators/citizenAddressValidator";

async function getMyAddress(request: Request, response: Response) {
  const userId = request.user.id;

  const address = await getCitizenAddress(userId);

  return response.json({
    address,
  });
}

async function createMyAddress(request: Request, response: Response) {
  const userId = request.user.id;
  const body = citizenAddressSchema.parse(request.body);

  const address = await createCitizenAddress(userId, body);

  return response.status(201).json({
    address,
  });
}

async function updateMyAddress(request: Request, response: Response) {
  const userId = request.user.id;
  const body = citizenAddressSchema.parse(request.body);

  const address = await updateCitizenAddress(userId, body);

  return response.json({
    address,
  });
}

export { getMyAddress, createMyAddress, updateMyAddress };