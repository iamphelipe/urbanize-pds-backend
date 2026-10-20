import type { Request, Response } from "express";
import {
  registerPushToken,
  unregisterPushToken,
} from "../services/pushTokenService";
import {
  registerPushTokenSchema,
  unregisterPushTokenSchema,
} from "../validators/pushTokenValidator";

async function registerPushTokenController(
  request: Request,
  response: Response,
) {
  const payload = registerPushTokenSchema.parse(request.body);
  const pushToken = await registerPushToken(request.user.id, payload);

  return response.json(pushToken);
}

async function unregisterPushTokenController(
  request: Request,
  response: Response,
) {
  const { expoPushToken } = unregisterPushTokenSchema.parse(request.body);
  const result = await unregisterPushToken(
    request.user.id,
    expoPushToken,
  );

  return response.json(result);
}

export {
  registerPushTokenController,
  unregisterPushTokenController,
};
