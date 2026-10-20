import type { Request, Response } from "express";

import {
  confirmCitizenAccountDeletion,
  reactivateCitizenAccount,
  requestCitizenAccountDeletionCode,
} from "../services/citizenAccountDeletionService";
import {
  confirmCitizenAccountDeletionSchema,
  reactivateCitizenAccountSchema,
} from "../validators/citizenAccountDeletionValidator";

function setSensitiveNoStoreHeaders(response: Response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");
}

async function requestDeletionCode(
  request: Request,
  response: Response,
) {
  setSensitiveNoStoreHeaders(response);

  const result =
    await requestCitizenAccountDeletionCode(
      request.user.id,
    );

  return response.json(result);
}

async function confirmDeletion(
  request: Request,
  response: Response,
) {
  setSensitiveNoStoreHeaders(response);

  const { code } =
    confirmCitizenAccountDeletionSchema.parse(
      request.body,
    );

  const result = await confirmCitizenAccountDeletion(
    request.user.id,
    code,
  );

  return response.json(result);
}

async function reactivateAccount(
  request: Request,
  response: Response,
) {
  setSensitiveNoStoreHeaders(response);

  const { token } =
    reactivateCitizenAccountSchema.parse(
      request.body,
    );

  const result =
    await reactivateCitizenAccount(token);

  return response.json(result);
}

export {
  requestDeletionCode,
  confirmDeletion,
  reactivateAccount,
};
