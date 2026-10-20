import type { Server as HttpServer } from "node:http";

import { SupportMessageVisibility, UserRole } from "@prisma/client";
import { Server, type Socket } from "socket.io";
import { ZodError } from "zod";

import { env } from "../config/env";
import { AppError } from "../errors/AppError";
import type {
  AuthenticatedUserContext,
  AuthenticatedUserSessionContext,
} from "../services/accessTokenService";
import { authenticateUserSession } from "../services/accessTokenService";
import { authenticateSupportSocketCredential } from "../services/supportRealtimeSessionService";
import {
  getAccessibleSupportTicket,
  markSupportTicketRead,
  sendSupportMessage,
  serializeRealtimeSupportMessage,
  serializeSupportMessage,
  type SupportMessageWithSender,
  type SupportTicketWithBase,
} from "../services/supportService";
import {
  supportSocketJoinSchema,
  supportSocketMessageSchema,
} from "../validators/supportValidator";

interface ClientToServerEvents {
  "support:ticket:join": (
    payload: unknown,
    acknowledge: Acknowledge,
  ) => void;
  "support:ticket:leave": (
    payload: unknown,
    acknowledge: Acknowledge,
  ) => void;
  "support:message:send": (
    payload: unknown,
    acknowledge: Acknowledge,
  ) => void;
  "support:ticket:read": (
    payload: unknown,
    acknowledge: Acknowledge,
  ) => void;
  "support:typing": (payload: unknown) => void;
}

interface ServerToClientEvents {
  "support:ticket:created": (payload: unknown) => void;
  "support:ticket:updated": (payload: unknown) => void;
  "support:ticket:transferred": (payload: unknown) => void;
  "support:message:created": (payload: unknown) => void;
  "support:ticket:read": (payload: unknown) => void;
  "support:typing": (payload: unknown) => void;
}

interface SocketData {
  user: AuthenticatedUserSessionContext;
  lastAuthenticatedAt: number;
  messageTimestamps: number[];
}

type Acknowledge = (payload: {
  ok: boolean;
  data?: unknown;
  error?: {
    statusCode: number;
    message: string;
    issues?: Array<{ field: string; message: string }>;
  };
}) => void;

type SupportSocketServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

type SupportSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

interface TicketReference {
  id: string;
  protocol?: string;
  scope?: string;
  status?: string;
  ownerType: string;
  municipalityId?: string | null;
  departmentId?: string | null;
  citizenId?: string | null;
  municipality?: { id: string } | null;
  department?: { id: string } | null;
  citizen?: { id: string } | null;
  responsibleLabel?: string;
  lastMessageAt?: Date | string;
  updatedAt?: Date | string;
}

let supportIo: SupportSocketServer | undefined;

const ticketPublicRoom = (ticketId: string) =>
  `support:ticket:${ticketId}:public`;
const ticketStaffRoom = (ticketId: string) =>
  `support:ticket:${ticketId}:staff`;
const userRoom = (userId: string) => `support:user:${userId}`;

function getMunicipalityId(ticket: TicketReference) {
  return ticket.municipalityId ?? ticket.municipality?.id ?? null;
}

function getDepartmentId(ticket: TicketReference) {
  return ticket.departmentId ?? ticket.department?.id ?? null;
}

function getCitizenId(ticket: TicketReference) {
  return ticket.citizenId ?? ticket.citizen?.id ?? null;
}

export function getSupportOwnerRoom(ticket: TicketReference) {
  if (ticket.ownerType === "ADMIN") {
    return "support:queue:admin";
  }

  if (ticket.ownerType === "MUNICIPALITY") {
    const municipalityId = getMunicipalityId(ticket);
    return municipalityId
      ? `support:queue:municipality:${municipalityId}`
      : undefined;
  }

  const departmentId = getDepartmentId(ticket);
  return departmentId
    ? `support:queue:department:${departmentId}`
    : undefined;
}

function getSupportAudienceRooms(ticket: TicketReference) {
  const rooms = new Set<string>();
  const ownerRoom = getSupportOwnerRoom(ticket);

  if (ownerRoom) {
    rooms.add(ownerRoom);
  }

  const municipalityId = getMunicipalityId(ticket);

  if (ticket.scope === "MUNICIPAL_SERVICE" && municipalityId) {
    rooms.add(`support:queue:municipality:${municipalityId}`);
  }

  return [...rooms];
}

function queueRoomsForUser(user: AuthenticatedUserContext) {
  if (user.role === UserRole.ADMIN) {
    return ["support:queue:admin"];
  }

  if (user.role === UserRole.MANAGER && user.municipalityId) {
    return [`support:queue:municipality:${user.municipalityId}`];
  }

  if (user.role === UserRole.DEPARTMENT_MANAGER && user.departmentId) {
    return [`support:queue:department:${user.departmentId}`];
  }

  return [];
}

function extractHandshakeToken(socket: SupportSocket) {
  const authToken = socket.handshake.auth?.token;

  if (typeof authToken === "string" && authToken.trim()) {
    return authToken.trim();
  }

  const authorization = socket.handshake.headers.authorization;

  if (typeof authorization === "string") {
    const [type, token] = authorization.split(" ");

    if (type === "Bearer" && token) {
      return token;
    }
  }

  throw new AppError(401, "Token não informado");
}

function socketError(error: unknown) {
  const statusCode = error instanceof AppError ? error.statusCode : 500;
  const message =
    error instanceof AppError
      ? error.message
      : error instanceof ZodError
        ? "Erro de validação"
        : "Erro interno do servidor";

  return {
    ok: false,
    error: {
      statusCode: error instanceof ZodError ? 400 : statusCode,
      message,
      ...(error instanceof ZodError && {
        issues: error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      }),
    },
  };
}

function consumeMessageRateLimit(socket: SupportSocket) {
  if (env.NODE_ENV === "test") {
    return;
  }

  const now = Date.now();
  socket.data.messageTimestamps = socket.data.messageTimestamps.filter(
    (timestamp) => now - timestamp < 60_000,
  );

  if (socket.data.messageTimestamps.length >= 30) {
    throw new AppError(
      429,
      "Muitas mensagens em pouco tempo. Aguarde alguns instantes.",
    );
  }

  socket.data.messageTimestamps.push(now);
}

async function reauthenticateSocket(
  socket: SupportSocket,
  force = false,
) {
  const now = Date.now();

  if (!force && now - socket.data.lastAuthenticatedAt < 10_000) {
    return socket.data.user;
  }

  const authenticatedUser = await authenticateUserSession(socket.data.user);
  const contextChanged =
    authenticatedUser.id !== socket.data.user.id ||
    authenticatedUser.role !== socket.data.user.role ||
    authenticatedUser.municipalityId !== socket.data.user.municipalityId ||
    authenticatedUser.departmentId !== socket.data.user.departmentId ||
    authenticatedUser.sessionVersion !== socket.data.user.sessionVersion;

  if (contextChanged) {
    throw new AppError(
      401,
      "A sessão foi alterada. Conecte novamente ao atendimento.",
    );
  }

  socket.data.user = authenticatedUser;
  socket.data.lastAuthenticatedAt = now;

  return authenticatedUser;
}

async function joinTicketRooms(
  socket: SupportSocket,
  ticketId: string,
) {
  await getAccessibleSupportTicket(ticketId, socket.data.user);
  await socket.join(ticketPublicRoom(ticketId));

  if (socket.data.user.role !== UserRole.CITIZEN) {
    await socket.join(ticketStaffRoom(ticketId));
  }
}

function ticketEventPayload(ticket: TicketReference) {
  return {
    id: ticket.id,
    protocol: ticket.protocol,
    status: ticket.status,
    ownerType: ticket.ownerType,
    municipalityId: getMunicipalityId(ticket),
    departmentId: getDepartmentId(ticket),
    responsibleLabel: ticket.responsibleLabel,
    lastMessageAt: ticket.lastMessageAt,
    updatedAt: ticket.updatedAt,
  };
}

export function emitSupportTicketCreated(ticket: TicketReference) {
  if (supportIo) {
    supportIo.to(getSupportAudienceRooms(ticket)).emit(
      "support:ticket:created",
      ticketEventPayload(ticket),
    );
  }
}

export function emitSupportTicketUpdated(ticket: TicketReference) {
  if (!supportIo) {
    return;
  }

  const payload = ticketEventPayload(ticket);
  const citizenId = getCitizenId(ticket);

  supportIo.to(ticketPublicRoom(ticket.id)).emit(
    "support:ticket:updated",
    payload,
  );

  supportIo
    .to(getSupportAudienceRooms(ticket))
    .emit("support:ticket:updated", payload);

  if (citizenId) {
    supportIo.to(userRoom(citizenId)).emit("support:ticket:updated", payload);
  }
}

export function emitSupportMessageCreated(
  ticket: SupportTicketWithBase,
  message: SupportMessageWithSender,
) {
  if (!supportIo) {
    return;
  }

  const payload = serializeRealtimeSupportMessage(message, ticket);

  if (message.visibility === SupportMessageVisibility.PUBLIC) {
    supportIo
      .to(ticketPublicRoom(ticket.id))
      .emit("support:message:created", payload);

    if (ticket.citizenId) {
      supportIo
        .to(userRoom(ticket.citizenId))
        .emit("support:message:created", payload);
    }
  } else {
    supportIo
      .to(ticketStaffRoom(ticket.id))
      .emit("support:message:created", payload);
  }

  supportIo
    .to(getSupportAudienceRooms(ticket))
    .emit("support:ticket:updated", ticketEventPayload(ticket));
}

export async function revalidateSupportTicketRooms(ticketId: string) {
  if (!supportIo) {
    return;
  }

  const sockets = await supportIo.in(ticketPublicRoom(ticketId)).fetchSockets();

  await Promise.all(
    sockets.map(async (socket) => {
      try {
        await getAccessibleSupportTicket(ticketId, socket.data.user);
      } catch {
        await socket.leave(ticketPublicRoom(ticketId));
        await socket.leave(ticketStaffRoom(ticketId));
      }
    }),
  );
}

export async function emitSupportTicketTransferred(ticket: TicketReference) {
  await revalidateSupportTicketRooms(ticket.id);

  if (!supportIo) {
    return;
  }

  const payload = ticketEventPayload(ticket);
  const citizenId = getCitizenId(ticket);

  supportIo
    .to(ticketPublicRoom(ticket.id))
    .emit("support:ticket:transferred", payload);

  supportIo
    .to(getSupportAudienceRooms(ticket))
    .emit("support:ticket:created", payload);

  if (citizenId) {
    supportIo
      .to(userRoom(citizenId))
      .emit("support:ticket:transferred", payload);
  }
}

export function initializeSupportRealtime(httpServer: HttpServer) {
  if (supportIo) {
    return supportIo;
  }

  supportIo = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >(httpServer, {
    cors: {
      origin: env.WEB_URL,
      credentials: true,
    },
    transports: ["websocket"],
    maxHttpBufferSize: 1_000_000,
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
      skipMiddlewares: false,
    },
  });

  supportIo.use(async (socket, next) => {
    try {
      const token = extractHandshakeToken(socket);
      socket.data.user = await authenticateSupportSocketCredential(token);

      if (socket.data.user.role === UserRole.EXECUTOR) {
        throw new AppError(
          403,
          "Executores não participam diretamente do atendimento ao cidadão",
        );
      }

      socket.data.lastAuthenticatedAt = Date.now();
      socket.data.messageTimestamps = [];
      next();
    } catch (error) {
      const authenticationError = new Error(
        error instanceof AppError ? error.message : "Não autorizado",
      ) as Error & { data?: unknown };

      authenticationError.data = socketError(error).error;
      next(authenticationError);
    }
  });

  supportIo.on("connection", async (socket) => {
    await socket.join(userRoom(socket.data.user.id));
    await socket.join(queueRoomsForUser(socket.data.user));

    const sessionValidationInterval = setInterval(() => {
      void reauthenticateSocket(socket, true).catch(() => {
        socket.disconnect(true);
      });
    }, 30_000);

    sessionValidationInterval.unref();
    socket.once("disconnect", () => {
      clearInterval(sessionValidationInterval);
    });

    socket.on("support:ticket:join", async (payload, acknowledge) => {
      try {
        await reauthenticateSocket(socket, true);
        const { ticketId } = supportSocketJoinSchema.parse(payload);
        await joinTicketRooms(socket, ticketId);
        acknowledge({ ok: true, data: { ticketId } });
      } catch (error) {
        acknowledge(socketError(error));
      }
    });

    socket.on("support:ticket:leave", async (payload, acknowledge) => {
      try {
        await reauthenticateSocket(socket);
        const { ticketId } = supportSocketJoinSchema.parse(payload);
        await socket.leave(ticketPublicRoom(ticketId));
        await socket.leave(ticketStaffRoom(ticketId));
        acknowledge({ ok: true, data: { ticketId } });
      } catch (error) {
        acknowledge(socketError(error));
      }
    });

    socket.on("support:message:send", async (payload, acknowledge) => {
      try {
        await reauthenticateSocket(socket, true);
        consumeMessageRateLimit(socket);
        const data = supportSocketMessageSchema.parse(payload);
        const result = await sendSupportMessage(data.ticketId, socket.data.user, {
          content: data.content,
          visibility: data.visibility,
          clientMessageId: data.clientMessageId,
        });

        if (!result.duplicate) {
          emitSupportMessageCreated(result.ticket, result.message);
        }

        acknowledge({
          ok: true,
          data: serializeSupportMessage(
            result.message,
            result.ticket,
            socket.data.user,
          ),
        });
      } catch (error) {
        acknowledge(socketError(error));
      }
    });

    socket.on("support:ticket:read", async (payload, acknowledge) => {
      try {
        await reauthenticateSocket(socket, true);
        const { ticketId } = supportSocketJoinSchema.parse(payload);
        const receipt = await markSupportTicketRead(ticketId, socket.data.user);

        supportIo
          ?.to(ticketPublicRoom(ticketId))
          .emit("support:ticket:read", {
            ticketId,
            readerRole: socket.data.user.role,
            lastReadAt: receipt.lastReadAt,
          });

        acknowledge({ ok: true, data: receipt });
      } catch (error) {
        acknowledge(socketError(error));
      }
    });

    socket.on("support:typing", async (payload) => {
      try {
        await reauthenticateSocket(socket);
        const { ticketId } = supportSocketJoinSchema.parse(payload);
        const ticket = await getAccessibleSupportTicket(
          ticketId,
          socket.data.user,
        );

        socket.to(ticketPublicRoom(ticketId)).emit("support:typing", {
          ticketId,
          role: socket.data.user.role,
          displayName:
            socket.data.user.role === UserRole.CITIZEN
              ? "Cidadão"
              : socket.data.user.role === UserRole.ADMIN
                ? "Equipe Urbanize"
                : socket.data.user.role === UserRole.MANAGER
                  ? "Gestão Municipal"
                  : ticket.department?.name ?? "Secretaria responsável",
        });
      } catch {
        // Eventos de digitação são efêmeros e não retornam erros ao cliente.
      }
    });
  });

  return supportIo;
}

export async function closeSupportRealtime() {
  if (!supportIo) {
    return;
  }

  await supportIo.close();
  supportIo = undefined;
}
