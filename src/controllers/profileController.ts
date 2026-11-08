import { Request, Response } from "express";
import {
  changeMyPasswordService,
  confirmMyEmailChangeService,
  getMyProfileService,
  requestMyEmailChangeService,
  updateMyProfileService,
} from "../services/profileService";
import {
  changeMyPasswordSchema,
  confirmMyEmailChangeSchema,
  requestMyEmailChangeSchema,
  requestStaffEmailChangeSchema,
  confirmStaffEmailChangeSchema,
  updateMyProfileSchema,
} from "../validators/profileValidator";

function setSensitiveNoStoreHeaders(response: Response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
}

export async function getMyProfileController(
  request: Request,
  response: Response,
) {
  const user = await getMyProfileService(request.user.id);

  return response.json({ user });
}

export async function updateMyProfileController(
  request: Request,
  response: Response,
) {
  const body = updateMyProfileSchema.parse(request.body);

  const user = await updateMyProfileService({
    userId: request.user.id,
    ...body,
  });

  return response.json({
    message: "Perfil atualizado com sucesso",
    user,
  });
}

export async function changeMyPasswordController(
  request: Request,
  response: Response,
) {
  const body = changeMyPasswordSchema.parse(request.body);

  const result = await changeMyPasswordService({
    userId: request.user.id,
    currentPassword: body.currentPassword,
    newPassword: body.newPassword,
  });

  return response.json(result);
}

export async function requestMyEmailChangeController(
  request: Request,
  response: Response,
) {
  setSensitiveNoStoreHeaders(response);

  const { email } = requestMyEmailChangeSchema.parse(
    request.body,
  );

  const result = await requestMyEmailChangeService({
    userId: request.user.id,
    email,
  });

  return response.json(result);
}

export async function confirmMyEmailChangeController(
  request: Request,
  response: Response,
) {
  setSensitiveNoStoreHeaders(response);

  const { code } = confirmMyEmailChangeSchema.parse(
    request.body,
  );

  const result = await confirmMyEmailChangeService({
    userId: request.user.id,
    code,
  });

  return response.json(result);
}

export async function requestStaffEmailChangeController(request: Request, response: Response) {
  setSensitiveNoStoreHeaders(response);
  const data = requestStaffEmailChangeSchema.parse(request.body);
  return response.json(await requestMyEmailChangeService({ ...data, userId: request.user.id }));
}

export async function confirmStaffEmailChangeController(request: Request, response: Response) {
  setSensitiveNoStoreHeaders(response);
  const data = confirmStaffEmailChangeSchema.parse(request.body);
  return response.json(await confirmMyEmailChangeService({ ...data, userId: request.user.id }));
}
