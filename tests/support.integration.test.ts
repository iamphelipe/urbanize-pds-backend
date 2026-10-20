import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import {
  ServiceRequestStatus,
  SupportMessageVisibility,
  SupportTicketCategory,
  SupportTicketOwnerType,
  SupportTicketScope,
  SupportTicketStatus,
  UserRole,
} from "@prisma/client";
import { io as createSocketClient, type Socket as ClientSocket } from "socket.io-client";

import { app } from "../src/app";
import { prisma } from "../src/lib/prisma";
import {
  closeSupportRealtime,
  initializeSupportRealtime,
} from "../src/realtime/supportRealtime";
import { generateAccessToken } from "../src/services/authService";
import { hashPassword } from "../src/utils/hash";

interface ApiResult {
  httpStatus: number;
  body: any;
}

let server: Server;
let baseUrl = "";

let municipalityAId = "";
let municipalityBId = "";
let departmentA1Id = "";
let departmentA2Id = "";
let departmentBId = "";
let requestWithDepartmentId = "";
let requestWithoutDepartmentId = "";

let adminToken = "";
let managerAToken = "";
let managerBToken = "";
let departmentManagerA1Token = "";
let departmentManagerA2Token = "";
let departmentManagerBToken = "";
let citizenAToken = "";
let citizenBToken = "";
let executorToken = "";

const sockets: ClientSocket[] = [];

async function api(
  path: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}/api${path}`, options);
  const body = await response.json().catch(() => ({}));

  return {
    httpStatus: response.status,
    body,
  };
}

function authHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
  };
}

function jsonOptions(
  method: "POST" | "PATCH",
  token: string,
  body?: unknown,
): RequestInit {
  return {
    method,
    headers: {
      ...authHeaders(token),
      "Content-Type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  };
}

async function createUser(input: {
  name: string;
  email: string;
  cpf: string;
  role: UserRole;
  municipalityId?: string;
  departmentId?: string;
}) {
  const user = await prisma.user.create({
    data: {
      ...input,
      password: await hashPassword("Senha-Suporte-Segura-2026"),
      emailVerifiedAt: new Date(),
    },
  });

  return {
    user,
    token: generateAccessToken(user),
  };
}

function createTicketBody(
  scope: SupportTicketScope,
  category: SupportTicketCategory,
  message: string,
  serviceRequestId?: string,
) {
  return {
    scope,
    category,
    message,
    ...(serviceRequestId && { serviceRequestId }),
  };
}

function emitWithAck(
  socket: ClientSocket,
  event: string,
  payload: unknown,
): Promise<any> {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

function connectSocket(token: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = createSocketClient(baseUrl, {
      transports: ["websocket"],
      auth: { token },
      forceNew: true,
      reconnection: false,
    });

    const timeout = setTimeout(() => {
      socket.disconnect();
      reject(new Error("Tempo excedido ao conectar ao WebSocket"));
    }, 5_000);

    socket.once("connect", () => {
      clearTimeout(timeout);
      sockets.push(socket);
      resolve(socket);
    });

    socket.once("connect_error", (error) => {
      clearTimeout(timeout);
      socket.disconnect();
      reject(error);
    });
  });
}

before(async () => {
  const municipalityA = await prisma.municipality.create({
    data: { name: "Município Suporte A", state: "GO" },
  });
  const municipalityB = await prisma.municipality.create({
    data: { name: "Município Suporte B", state: "SP" },
  });
  municipalityAId = municipalityA.id;
  municipalityBId = municipalityB.id;

  const [departmentA1, departmentA2, departmentB] = await Promise.all([
    prisma.department.create({
      data: { name: "Secretaria de Obras", municipalityId: municipalityAId },
    }),
    prisma.department.create({
      data: { name: "Secretaria de Meio Ambiente", municipalityId: municipalityAId },
    }),
    prisma.department.create({
      data: { name: "Secretaria de Obras B", municipalityId: municipalityBId },
    }),
  ]);
  departmentA1Id = departmentA1.id;
  departmentA2Id = departmentA2.id;
  departmentBId = departmentB.id;

  const admin = await createUser({
    name: "Admin Suporte",
    email: "admin.support@urbanize.test",
    cpf: "90000000001",
    role: UserRole.ADMIN,
  });
  const managerA = await createUser({
    name: "Gestor Suporte A",
    email: "manager.a.support@urbanize.test",
    cpf: "90000000002",
    role: UserRole.MANAGER,
    municipalityId: municipalityAId,
  });
  const managerB = await createUser({
    name: "Gestor Suporte B",
    email: "manager.b.support@urbanize.test",
    cpf: "90000000003",
    role: UserRole.MANAGER,
    municipalityId: municipalityBId,
  });
  const departmentManagerA1 = await createUser({
    name: "Responsável Obras A",
    email: "department.a1.support@urbanize.test",
    cpf: "90000000004",
    role: UserRole.DEPARTMENT_MANAGER,
    municipalityId: municipalityAId,
    departmentId: departmentA1Id,
  });
  const departmentManagerA2 = await createUser({
    name: "Responsável Ambiente A",
    email: "department.a2.support@urbanize.test",
    cpf: "90000000005",
    role: UserRole.DEPARTMENT_MANAGER,
    municipalityId: municipalityAId,
    departmentId: departmentA2Id,
  });
  const departmentManagerB = await createUser({
    name: "Responsável Obras B",
    email: "department.b.support@urbanize.test",
    cpf: "90000000006",
    role: UserRole.DEPARTMENT_MANAGER,
    municipalityId: municipalityBId,
    departmentId: departmentBId,
  });
  const citizenA = await createUser({
    name: "Cidadão Suporte A",
    email: "citizen.a.support@urbanize.test",
    cpf: "90000000007",
    role: UserRole.CITIZEN,
    municipalityId: municipalityAId,
  });
  const citizenB = await createUser({
    name: "Cidadão Suporte B",
    email: "citizen.b.support@urbanize.test",
    cpf: "90000000008",
    role: UserRole.CITIZEN,
    municipalityId: municipalityBId,
  });
  const executor = await createUser({
    name: "Executor Suporte A",
    email: "executor.support@urbanize.test",
    cpf: "90000000009",
    role: UserRole.EXECUTOR,
    municipalityId: municipalityAId,
    departmentId: departmentA1Id,
  });

  adminToken = admin.token;
  managerAToken = managerA.token;
  managerBToken = managerB.token;
  departmentManagerA1Token = departmentManagerA1.token;
  departmentManagerA2Token = departmentManagerA2.token;
  departmentManagerBToken = departmentManagerB.token;
  citizenAToken = citizenA.token;
  citizenBToken = citizenB.token;
  executorToken = executor.token;

  const [requestWithDepartment, requestWithoutDepartment] =
    await Promise.all([
      prisma.serviceRequest.create({
        data: {
          description: "Reparo de asfalto em execução",
          latitude: -16.6869,
          longitude: -49.2648,
          street: "Rua do Atendimento",
          district: "Centro",
          city: municipalityA.name,
          state: municipalityA.state,
          categoryName: "Asfaltamento",
          status: ServiceRequestStatus.IN_PROGRESS,
          citizenId: citizenA.user.id,
          municipalityId: municipalityAId,
          departmentId: departmentA1Id,
        },
      }),
      prisma.serviceRequest.create({
        data: {
          description: "Solicitação ainda em análise",
          latitude: -16.6869,
          longitude: -49.2648,
          street: "Rua da Triagem",
          district: "Centro",
          city: municipalityA.name,
          state: municipalityA.state,
          categoryName: "Outros",
          status: ServiceRequestStatus.RECEIVED,
          citizenId: citizenA.user.id,
          municipalityId: municipalityAId,
        },
      }),
    ]);
  requestWithDepartmentId = requestWithDepartment.id;
  requestWithoutDepartmentId = requestWithoutDepartment.id;

  server = createServer(app);
  initializeSupportRealtime(server);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  sockets.forEach((socket) => socket.disconnect());
  await closeSupportRealtime();

  if (server.listening) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await prisma.$disconnect();
});

describe("atendimento e suporte", () => {
  it("separa suporte da plataforma e atendimento municipal sem passar tudo pelo ADMIN", async () => {
    const platform = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.PLATFORM,
          SupportTicketCategory.TECHNICAL_ERROR,
          "O aplicativo fecha quando tento abrir meu perfil.",
        ),
      ),
    );
    assert.equal(platform.httpStatus, 201);
    assert.equal(platform.body.ownerType, SupportTicketOwnerType.ADMIN);
    assert.match(platform.body.protocol, /^SUP-\d{8}-[A-F0-9]{6}$/);

    const municipal = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.MUNICIPAL_SERVICE,
          SupportTicketCategory.MUNICIPAL_GENERAL,
          "Preciso de orientação sobre qual Secretaria atende meu bairro.",
        ),
      ),
    );
    assert.equal(municipal.httpStatus, 201);
    assert.equal(municipal.body.ownerType, SupportTicketOwnerType.MUNICIPALITY);

    const adminList = await api("/support/tickets", {
      headers: authHeaders(adminToken),
    });
    assert.equal(adminList.httpStatus, 200);
    assert.ok(adminList.body.data.some((item: any) => item.id === platform.body.id));
    assert.ok(!adminList.body.data.some((item: any) => item.id === municipal.body.id));

    const managerList = await api("/support/tickets", {
      headers: authHeaders(managerAToken),
    });
    assert.equal(managerList.httpStatus, 200);
    assert.ok(managerList.body.data.some((item: any) => item.id === municipal.body.id));
    assert.ok(!managerList.body.data.some((item: any) => item.id === platform.body.id));

    const otherManager = await api(`/support/tickets/${municipal.body.id}`, {
      headers: authHeaders(managerBToken),
    });
    assert.equal(otherManager.httpStatus, 404);

    const executorList = await api("/support/tickets", {
      headers: authHeaders(executorToken),
    });
    assert.equal(executorList.httpStatus, 403);
  });

  it("roteia a solicitação conforme a Secretaria e o estado operacional", async () => {
    const departmentTicket = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.MUNICIPAL_SERVICE,
          SupportTicketCategory.SERVICE_REQUEST_EXECUTION,
          "O executor não compareceu ao local combinado.",
          requestWithDepartmentId,
        ),
      ),
    );
    assert.equal(departmentTicket.httpStatus, 201);
    assert.equal(
      departmentTicket.body.ownerType,
      SupportTicketOwnerType.DEPARTMENT,
    );
    assert.equal(departmentTicket.body.department.id, departmentA1Id);

    const departmentAccess = await api(
      `/support/tickets/${departmentTicket.body.id}`,
      { headers: authHeaders(departmentManagerA1Token) },
    );
    assert.equal(departmentAccess.httpStatus, 200);

    const sameMunicipalityWrongDepartment = await api(
      `/support/tickets/${departmentTicket.body.id}`,
      { headers: authHeaders(departmentManagerA2Token) },
    );
    assert.equal(sameMunicipalityWrongDepartment.httpStatus, 404);

    const otherMunicipalityDepartment = await api(
      `/support/tickets/${departmentTicket.body.id}`,
      { headers: authHeaders(departmentManagerBToken) },
    );
    assert.equal(otherMunicipalityDepartment.httpStatus, 404);

    const managerOversight = await api(
      `/support/tickets/${departmentTicket.body.id}`,
      { headers: authHeaders(managerAToken) },
    );
    assert.equal(managerOversight.httpStatus, 200);

    const analysisTicket = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.MUNICIPAL_SERVICE,
          SupportTicketCategory.SERVICE_REQUEST_DELAY,
          "Minha solicitação continua parada e sem encaminhamento.",
          requestWithoutDepartmentId,
        ),
      ),
    );
    assert.equal(analysisTicket.httpStatus, 201);
    assert.equal(
      analysisTicket.body.ownerType,
      SupportTicketOwnerType.MUNICIPALITY,
    );
  });

  it("evita filas órfãs quando o município ainda não possui Gestor ativo", async () => {
    const municipalityWithoutManager = await prisma.municipality.create({
      data: { name: "Município Sem Gestor", state: "MG" },
    });
    const citizenWithoutManager = await createUser({
      name: "Cidadão Sem Gestor",
      email: "citizen.without.manager@urbanize.test",
      cpf: "90000000010",
      role: UserRole.CITIZEN,
      municipalityId: municipalityWithoutManager.id,
    });

    const fallbackTicket = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenWithoutManager.token,
        createTicketBody(
          SupportTicketScope.MUNICIPAL_SERVICE,
          SupportTicketCategory.MUNICIPAL_GENERAL,
          "Preciso de atendimento da prefeitura, mas ainda não há Gestor.",
        ),
      ),
    );

    assert.equal(fallbackTicket.httpStatus, 201);
    assert.equal(fallbackTicket.body.scope, SupportTicketScope.MUNICIPAL_SERVICE);
    assert.equal(fallbackTicket.body.ownerType, SupportTicketOwnerType.ADMIN);

    const adminDetail = await api(
      `/support/tickets/${fallbackTicket.body.id}`,
      { headers: authHeaders(adminToken) },
    );
    assert.equal(adminDetail.httpStatus, 200);
    assert.equal(
      adminDetail.body.events[0].metadata.fallbackReason,
      "MUNICIPALITY_WITHOUT_ACTIVE_MANAGER",
    );

    const transferWithoutManager = await api(
      `/support/tickets/${fallbackTicket.body.id}/transfer`,
      jsonOptions("POST", adminToken, {
        targetOwnerType: SupportTicketOwnerType.MUNICIPALITY,
        reason: "Tentativa de encaminhar para uma Gestão ainda não cadastrada.",
      }),
    );
    assert.equal(transferWithoutManager.httpStatus, 409);
  });

  it("protege notas internas, atribuição e isolamento das mensagens", async () => {
    const created = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.MUNICIPAL_SERVICE,
          SupportTicketCategory.SERVICE_REQUEST_RESULT,
          "O serviço foi concluído apenas parcialmente.",
          requestWithDepartmentId,
        ),
      ),
    );
    const ticketId = created.body.id;

    const replyBeforeClaim = await api(
      `/support/tickets/${ticketId}/messages`,
      jsonOptions("POST", departmentManagerA1Token, {
        content: "Vamos verificar a situação informada.",
      }),
    );
    assert.equal(replyBeforeClaim.httpStatus, 409);

    const claim = await api(
      `/support/tickets/${ticketId}/claim`,
      jsonOptions("PATCH", departmentManagerA1Token),
    );
    assert.equal(claim.httpStatus, 200);
    assert.equal(claim.body.status, SupportTicketStatus.IN_PROGRESS);

    const wrongClaim = await api(
      `/support/tickets/${ticketId}/claim`,
      jsonOptions("PATCH", departmentManagerA2Token),
    );
    assert.equal(wrongClaim.httpStatus, 404);

    const publicMessage = await api(
      `/support/tickets/${ticketId}/messages`,
      jsonOptions("POST", departmentManagerA1Token, {
        content: "Vamos conferir as evidências e retornar pelo atendimento.",
        clientMessageId: randomUUID(),
      }),
    );
    assert.equal(publicMessage.httpStatus, 201);

    const internalMessage = await api(
      `/support/tickets/${ticketId}/messages`,
      jsonOptions("POST", departmentManagerA1Token, {
        content: "Nota interna para conferir a equipe de campo.",
        visibility: SupportMessageVisibility.INTERNAL,
        clientMessageId: randomUUID(),
      }),
    );
    assert.equal(internalMessage.httpStatus, 201);

    const citizenInternalAttempt = await api(
      `/support/tickets/${ticketId}/messages`,
      jsonOptions("POST", citizenAToken, {
        content: "Tentativa indevida de nota interna.",
        visibility: SupportMessageVisibility.INTERNAL,
      }),
    );
    assert.equal(citizenInternalAttempt.httpStatus, 403);

    const citizenMessages = await api(
      `/support/tickets/${ticketId}/messages`,
      { headers: authHeaders(citizenAToken) },
    );
    assert.equal(citizenMessages.httpStatus, 200);
    assert.equal(citizenMessages.body.data.length, 2);
    assert.ok(
      !citizenMessages.body.data.some((message: any) =>
        message.content.includes("Nota interna"),
      ),
    );

    const managerMessages = await api(
      `/support/tickets/${ticketId}/messages`,
      { headers: authHeaders(managerAToken) },
    );
    assert.equal(managerMessages.httpStatus, 200);
    assert.equal(managerMessages.body.data.length, 3);
  });

  it("obriga encaminhamentos entre Secretarias a passarem pelo Gestor", async () => {
    const created = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.MUNICIPAL_SERVICE,
          SupportTicketCategory.SERVICE_REQUEST_EXECUTION,
          "A equipe enviada não era responsável por este serviço.",
          requestWithDepartmentId,
        ),
      ),
    );
    const ticketId = created.body.id;

    const directDepartmentTransfer = await api(
      `/support/tickets/${ticketId}/transfer`,
      jsonOptions("POST", departmentManagerA1Token, {
        targetOwnerType: SupportTicketOwnerType.DEPARTMENT,
        departmentId: departmentA2Id,
        reason: "Aparentemente pertence a outra Secretaria municipal.",
      }),
    );
    assert.equal(directDepartmentTransfer.httpStatus, 403);

    const returnToManager = await api(
      `/support/tickets/${ticketId}/transfer`,
      jsonOptions("POST", departmentManagerA1Token, {
        targetOwnerType: SupportTicketOwnerType.MUNICIPALITY,
        reason: "A demanda precisa de nova definição da Secretaria responsável.",
      }),
    );
    assert.equal(returnToManager.httpStatus, 200);
    assert.equal(
      returnToManager.body.ownerType,
      SupportTicketOwnerType.MUNICIPALITY,
    );
    assert.equal(returnToManager.body.status, SupportTicketStatus.NEW);

    const formerDepartment = await api(`/support/tickets/${ticketId}`, {
      headers: authHeaders(departmentManagerA1Token),
    });
    assert.equal(formerDepartment.httpStatus, 404);

    const managerDetail = await api(`/support/tickets/${ticketId}`, {
      headers: authHeaders(managerAToken),
    });
    assert.equal(managerDetail.httpStatus, 200);
    assert.equal(managerDetail.body.transfers.length, 1);
    assert.equal(
      managerDetail.body.transfers[0].reason,
      "A demanda precisa de nova definição da Secretaria responsável.",
    );

    const transferToAdmin = await api(
      `/support/tickets/${ticketId}/transfer`,
      jsonOptions("POST", managerAToken, {
        targetOwnerType: SupportTicketOwnerType.ADMIN,
        reason: "Foi identificado um erro técnico que impede a nova triagem.",
      }),
    );
    assert.equal(transferToAdmin.httpStatus, 200);
    assert.equal(transferToAdmin.body.ownerType, SupportTicketOwnerType.ADMIN);

    const managerAfterEscalation = await api(`/support/tickets/${ticketId}`, {
      headers: authHeaders(managerAToken),
    });
    assert.equal(managerAfterEscalation.httpStatus, 404);

    const adminAfterEscalation = await api(`/support/tickets/${ticketId}`, {
      headers: authHeaders(adminToken),
    });
    assert.equal(adminAfterEscalation.httpStatus, 200);
  });

  it("reabre um atendimento resolvido quando o cidadão responde", async () => {
    const created = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.PLATFORM,
          SupportTicketCategory.ACCOUNT_DATA,
          "Não consigo concluir a alteração dos meus dados.",
        ),
      ),
    );
    const ticketId = created.body.id;

    const claim = await api(
      `/support/tickets/${ticketId}/claim`,
      jsonOptions("PATCH", adminToken),
    );
    assert.equal(claim.httpStatus, 200);

    const resolve = await api(
      `/support/tickets/${ticketId}/status`,
      jsonOptions("PATCH", adminToken, {
        status: SupportTicketStatus.RESOLVED,
      }),
    );
    assert.equal(resolve.httpStatus, 200);
    assert.equal(resolve.body.status, SupportTicketStatus.RESOLVED);

    const citizenReply = await api(
      `/support/tickets/${ticketId}/messages`,
      jsonOptions("POST", citizenAToken, {
        content: "O problema ainda acontece depois da orientação.",
      }),
    );
    assert.equal(citizenReply.httpStatus, 201);

    const detail = await api(`/support/tickets/${ticketId}`, {
      headers: authHeaders(citizenAToken),
    });
    assert.equal(detail.httpStatus, 200);
    assert.equal(detail.body.status, SupportTicketStatus.IN_PROGRESS);
  });

  it("entrega mensagens por WebSocket com autenticação e idempotência", async () => {
    const created = await api(
      "/support/tickets",
      jsonOptions(
        "POST",
        citizenAToken,
        createTicketBody(
          SupportTicketScope.PLATFORM,
          SupportTicketCategory.TECHNICAL_ERROR,
          "O mapa não carrega quando abro uma solicitação.",
        ),
      ),
    );
    const ticketId = created.body.id;

    const claim = await api(
      `/support/tickets/${ticketId}/claim`,
      jsonOptions("PATCH", adminToken),
    );
    assert.equal(claim.httpStatus, 200);

    const realtimeSession = await api(
      "/support/realtime-session",
      jsonOptions("POST", adminToken),
    );
    assert.equal(realtimeSession.httpStatus, 200);
    assert.equal(typeof realtimeSession.body.token, "string");
    assert.equal(realtimeSession.body.expiresInSeconds, 60);

    const realtimeCredentialAsAccessToken = await api("/me", {
      headers: authHeaders(realtimeSession.body.token),
    });
    assert.equal(realtimeCredentialAsAccessToken.httpStatus, 401);

    const executorRealtimeSession = await api(
      "/support/realtime-session",
      jsonOptions("POST", executorToken),
    );
    assert.equal(executorRealtimeSession.httpStatus, 403);

    const [citizenSocket, adminSocket, managerSocket] = await Promise.all([
      connectSocket(citizenAToken),
      connectSocket(realtimeSession.body.token),
      connectSocket(managerAToken),
    ]);

    const citizenJoin = await emitWithAck(citizenSocket, "support:ticket:join", {
      ticketId,
    });
    const adminJoin = await emitWithAck(adminSocket, "support:ticket:join", {
      ticketId,
    });
    const managerJoin = await emitWithAck(managerSocket, "support:ticket:join", {
      ticketId,
    });
    assert.equal(citizenJoin.ok, true);
    assert.equal(adminJoin.ok, true);
    assert.equal(managerJoin.ok, false);
    assert.equal(managerJoin.error.statusCode, 404);

    const receivedByCitizen = new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Mensagem WebSocket não recebida pelo cidadão")),
        5_000,
      );

      citizenSocket.once("support:message:created", (message) => {
        clearTimeout(timeout);
        resolve(message);
      });
    });

    const clientMessageId = randomUUID();
    const firstAck = await emitWithAck(adminSocket, "support:message:send", {
      ticketId,
      content: "Estamos verificando o carregamento do mapa.",
      visibility: SupportMessageVisibility.PUBLIC,
      clientMessageId,
    });
    assert.equal(firstAck.ok, true);

    const realtimeMessage = await receivedByCitizen;
    assert.equal(
      realtimeMessage.content,
      "Estamos verificando o carregamento do mapa.",
    );
    assert.equal(realtimeMessage.sender.displayName, "Equipe Urbanize");

    const duplicateAck = await emitWithAck(adminSocket, "support:message:send", {
      ticketId,
      content: "Estamos verificando o carregamento do mapa.",
      visibility: SupportMessageVisibility.PUBLIC,
      clientMessageId,
    });
    assert.equal(duplicateAck.ok, true);

    const persistedMessages = await prisma.supportMessage.count({
      where: { senderId: { not: null }, clientMessageId },
    });
    assert.equal(persistedMessages, 1);

    const readAck = await emitWithAck(citizenSocket, "support:ticket:read", {
      ticketId,
    });
    assert.equal(readAck.ok, true);

    const otherCitizen = await api(`/support/tickets/${ticketId}`, {
      headers: authHeaders(citizenBToken),
    });
    assert.equal(otherCitizen.httpStatus, 404);
  });
});
