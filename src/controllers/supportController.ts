import { UserRole } from "@prisma/client";
import type { Request, Response } from "express";

import {
  emitSupportMessageCreated,
  emitSupportTicketCreated,
  emitSupportTicketTransferred,
  emitSupportTicketUpdated,
} from "../realtime/supportRealtime";
import type { AuthenticatedUserContext } from "../services/accessTokenService";
import { createSupportRealtimeSession } from "../services/supportRealtimeSessionService";
import {
  claimSupportTicket,
  createSupportTicket,
  getSupportMessageForActor,
  getSupportTicketById,
  listSupportMessages,
  listSupportTickets,
  markSupportTicketRead,
  sendSupportMessage,
  transferSupportTicket,
  updateSupportTicketStatus,
} from "../services/supportService";
import {
  createSupportTicketSchema,
  listSupportMessagesQuerySchema,
  listSupportTicketsQuerySchema,
  sendSupportMessageSchema,
  supportTicketIdParamSchema,
  transferSupportTicketSchema,
  updateSupportTicketStatusSchema,
} from "../validators/supportValidator";

function getActor(request: Request): AuthenticatedUserContext {
  return {
    id: request.user.id,
    role: request.user.role as UserRole,
    municipalityId: request.user.municipalityId,
    departmentId: request.user.departmentId,
  };
}

export function createSupportRealtimeSessionController(
  request: Request,
  response: Response,
) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Pragma", "no-cache");

  return response.json(
    createSupportRealtimeSession({
      ...getActor(request),
      sessionVersion: request.user.sessionVersion,
    }),
  );
}

export async function createSupportTicketController(
  request: Request,
  response: Response,
) {
  const data = createSupportTicketSchema.parse(request.body);
  const ticket = await createSupportTicket(request.user.id, data);

  emitSupportTicketCreated(ticket);

  return response.status(201).json(ticket);
}

export async function listSupportTicketsController(
  request: Request,
  response: Response,
) {
  const query = listSupportTicketsQuerySchema.parse(request.query);
  const result = await listSupportTickets(getActor(request), query);

  return response.json(result);
}

export async function getSupportTicketController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const ticket = await getSupportTicketById(id, getActor(request));

  return response.json(ticket);
}

export async function listSupportMessagesController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const query = listSupportMessagesQuerySchema.parse(request.query);
  const result = await listSupportMessages(id, getActor(request), query);

  return response.json(result);
}

export async function sendSupportMessageController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const data = sendSupportMessageSchema.parse(request.body);
  const actor = getActor(request);
  const result = await sendSupportMessage(id, actor, data);

  if (!result.duplicate) {
    emitSupportMessageCreated(result.ticket, result.message);
  }

  const message = await getSupportMessageForActor(result.message.id, actor);

  return response.status(result.duplicate ? 200 : 201).json(message);
}

export async function claimSupportTicketController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const ticket = await claimSupportTicket(id, getActor(request));

  emitSupportTicketUpdated(ticket);

  return response.json(ticket);
}

export async function updateSupportTicketStatusController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const { status } = updateSupportTicketStatusSchema.parse(request.body);
  const ticket = await updateSupportTicketStatus(
    id,
    getActor(request),
    status,
  );

  emitSupportTicketUpdated(ticket);

  return response.json(ticket);
}

export async function transferSupportTicketController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const data = transferSupportTicketSchema.parse(request.body);
  const ticket = await transferSupportTicket(id, getActor(request), data);

  await emitSupportTicketTransferred(ticket);

  return response.json(ticket);
}

export async function markSupportTicketReadController(
  request: Request,
  response: Response,
) {
  const { id } = supportTicketIdParamSchema.parse(request.params);
  const receipt = await markSupportTicketRead(id, getActor(request));

  return response.json(receipt);
}
