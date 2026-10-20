import type { Request, Response } from "express";
import {
  listNotificationsQuerySchema,
  notificationIdParamSchema,
} from "../validators/notificationValidator";
import {
  getUnreadNotificationsCount,
  listMyNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from "../services/notificationService";

async function listNotificationsController(
  request: Request,
  response: Response,
) {
  const query = listNotificationsQuerySchema.parse(request.query);

  const result = await listMyNotifications(request.user.id, {
    page: query.page,
    limit: query.limit,
    unreadOnly: query.unreadOnly,
  });

  return response.json(result);
}

async function unreadNotificationsCountController(
  request: Request,
  response: Response,
) {
  const result = await getUnreadNotificationsCount(request.user.id);

  return response.json(result);
}

async function markNotificationReadController(
  request: Request,
  response: Response,
) {
  const { id } = notificationIdParamSchema.parse(request.params);
  const notification = await markNotificationAsRead(id, request.user.id);

  return response.json(notification);
}

async function markAllNotificationsReadController(
  request: Request,
  response: Response,
) {
  const result = await markAllNotificationsAsRead(request.user.id);

  return response.json(result);
}

export {
  listNotificationsController,
  markAllNotificationsReadController,
  markNotificationReadController,
  unreadNotificationsCountController,
};
