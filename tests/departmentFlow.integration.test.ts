import { cpfFixture } from "./cpfFixture";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { AppError } from "../src/errors/AppError";
import { env } from "../src/config/env";
import jwt from "jsonwebtoken";
import {
  resetUserPasswordService,
  updateUserRoleService,
  updateUserService,
  updateUserStatusService,
} from "../src/services/userService";
import { hashEmailVerificationCode } from "../src/utils/emailVerificationCode";

import {
  ServiceRequestCompletionStatus,
  ServiceRequestStatus,
  UserRole,
  MunicipalityStatus,
  ServiceRequestPriority,
} from "@prisma/client";

import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";

import { app } from "../src/app";
import { imageStorage } from "../src/config/imageStorage";
import {
  buildCompletionImageUrl,
  buildServiceRequestImageUrl,
  completionUploadsDirectory,
  resolveUploadedFilePath,
  temporaryUploadsDirectory,
  uploadsDirectory as mediaUploadsDirectory,
} from "../src/config/mediaStorage";
import { prisma } from "../src/lib/prisma";
import { ImageStorageError } from "../src/storage/imageStorage";
import { comparePassword, hashPassword } from "../src/utils/hash";
import {
  newPasswordSchema,
  passwordInputSchema,
} from "../src/validators/passwordValidator";
import {
  findOpenApiPathCollisions,
  isSwaggerEnabled,
  swaggerSpec,
  validateOpenApiSpec,
} from "../src/config/swagger";
import {
  isPasswordInBlocklist,
  normalizePasswordForBlocklist,
  passwordBlocklistMetadata,
  passwordBlocklistSize,
} from "../src/security/passwordBlocklist";

interface Credentials {
  id: string;
  email: string;
  password: string;
}

interface ApiResult {
  httpStatus: number;
  body: any;
}

interface AuthSession {
  accessToken: string;
  refreshCookie: string;
}

interface MobileAuthSession {
  accessToken: string;
  refreshToken: string;
}

let server: Server | undefined;
let baseUrl = "";

let municipalityAId = "";
let municipalityBId = "";
let departmentA1Id = "";
let departmentA2Id = "";
let departmentBId = "";

let managerA: Credentials;
let managerB: Credentials;
let departmentManagerA1: Credentials;
let departmentManagerA2: Credentials;
let departmentManagerB: Credentials;
let executorA1: Credentials;
let citizen: Credentials;

let managerAToken = "";
let managerBToken = "";
let departmentManagerA1Token = "";
let departmentManagerA2Token = "";
let executorA1Token = "";

let scopedRequestA1Id = "";
let scopedRequestA2Id = "";
let workflowRequestId = "";
let returnRequestId = "";

async function api(
  path: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}${path}`, options);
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
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  token: string,
  body?: unknown,
): RequestInit {
  return {
    method,
    headers: {
      ...authHeaders(token),
      "Content-Type": "application/json",
    },
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  };
}

const completionUploadDirectory = completionUploadsDirectory;

const validPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function bufferToArrayBuffer(content: Buffer) {
  return content.buffer.slice(
    content.byteOffset,
    content.byteOffset + content.byteLength,
  ) as ArrayBuffer;
}

function appendFileToFormData(
  formData: FormData,
  fieldName: string,
  {
    content = validPng,
    filename,
    mimeType = "image/png",
  }: {
    content?: Buffer;
    filename: string;
    mimeType?: string;
  },
) {
  formData.append(
    fieldName,
    new Blob([bufferToArrayBuffer(content)], { type: mimeType }),
    filename,
  );
}

function crc32(input: Buffer) {
  let crc = ~0;

  for (const byte of input) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }

  const output = Buffer.alloc(4);
  output.writeUInt32BE((~crc) >>> 0);

  return output;
}

function pngChunk(type: string, data = Buffer.alloc(0)) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);

  const typeBuffer = Buffer.from(type, "ascii");
  const checksum = crc32(Buffer.concat([typeBuffer, data]));

  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function pngWithDeclaredDimensions(width: number, height: number) {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.alloc(1))),
    pngChunk("IEND"),
  ]);
}

function citizenRequestOptions(
  token: string,
  {
    categoryId = "OTHER",
    description,
    filename,
    images,
    city = "Município de Teste A",
    state = "GO",
  }: {
    categoryId?: string;
    description: string;
    filename: string;
    images?: Array<{
      content?: Buffer;
      filename: string;
      mimeType?: string;
    }>;
    city?: string;
    state?: string;
  },
): RequestInit {
  const formData = new FormData();

  formData.append("description", description);
  if (categoryId) {
    formData.append("categoryId", categoryId);
  }
  formData.append("latitude", "-16.6869");
  formData.append("longitude", "-49.2648");
  formData.append("street", "Rua da Triagem Automática");
  formData.append("district", "Centro");
  formData.append("city", city);
  formData.append("state", state);
  formData.append("zipCode", "74000000");

  for (const image of images ?? [{ filename }]) {
    appendFileToFormData(formData, "images", image);
  }

  return {
    method: "POST",
    headers: authHeaders(token),
    body: formData,
  };
}

async function removeCitizenRequestUploads(body: any) {
  const uploadedFilePaths = Array.isArray(body?.images)
    ? body.images.map((image: { imageUrl: string }) =>
        resolveUploadedFilePath(image.imageUrl),
      )
    : [];

  await Promise.all(
    uploadedFilePaths.map((filePath: string) =>
      fs.rm(filePath, { force: true }),
    ),
  );
}

async function listCompletionUploadFiles() {
  await fs.mkdir(completionUploadDirectory, { recursive: true });

  return (await fs.readdir(completionUploadDirectory)).sort();
}

async function listRootUploadFiles() {
  await fs.mkdir(mediaUploadsDirectory, { recursive: true });

  const entries = await fs.readdir(mediaUploadsDirectory, {
    withFileTypes: true,
  });

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

async function listFilesRecursively(directory: string): Promise<string[]> {
  const entries = await fs
    .readdir(directory, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        return [];
      }

      throw error;
    });

  const files = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        return listFilesRecursively(entryPath);
      }

      if (entry.isFile()) {
        return [entryPath];
      }

      return [];
    }),
  );

  return files.flat().sort();
}

async function listTemporaryUploadFiles() {
  return listFilesRecursively(temporaryUploadsDirectory);
}

function countFilesOutsideBaseline(files: string[], baseline: Set<string>) {
  return files.filter((file) => !baseline.has(file)).length;
}

async function withPrismaTransactionFailure<T>(
  assertFinalFilesWereWritten: () => Promise<void>,
  operation: () => Promise<T>,
) {
  const originalTransaction = prisma.$transaction;
  let transactionCalls = 0;

  (prisma as any).$transaction = async () => {
    transactionCalls += 1;
    await assertFinalFilesWereWritten();
    throw new Error("Falha sintética de persistência");
  };

  try {
    const result = await operation();
    assert.equal(transactionCalls, 1);
    return result;
  } finally {
    (prisma as any).$transaction = originalTransaction;
  }
}

function completionPhotoOptions(
  token: string,
  {
    note,
    content = validPng,
    filename = "evidencia.png",
    mimeType = "image/png",
  }: {
    note?: string;
    content?: Buffer;
    filename?: string;
    mimeType?: string;
  } = {},
): RequestInit {
  const formData = new FormData();

  if (note !== undefined) {
    formData.append("note", note);
  }

  appendFileToFormData(formData, "photos", {
    content,
    filename,
    mimeType,
  });

  return {
    method: "PATCH",
    headers: authHeaders(token),
    body: formData,
  };
}

function completionPhotosOptions(
  token: string,
  photos: Array<{
    content?: Buffer;
    filename: string;
    mimeType: string;
  }>,
  note?: string,
): RequestInit {
  const formData = new FormData();

  if (note !== undefined) {
    formData.append("note", note);
  }

  for (const photo of photos) {
    const content = photo.content ?? validPng;

    appendFileToFormData(formData, "photos", {
      content,
      filename: photo.filename,
      mimeType: photo.mimeType,
    });
  }

  return {
    method: "PATCH",
    headers: authHeaders(token),
    body: formData,
  };
}

async function login(credentials: Credentials) {
  const result = await api("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
    }),
  });

  assert.equal(result.httpStatus, 200, JSON.stringify(result.body));

  const token = result.body.accessToken ?? result.body.token;
  assert.equal(typeof token, "string");

  return token as string;
}

async function loginWithSession(
  credentials: Credentials,
): Promise<AuthSession> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
    }),
  });

  const body = await response.json().catch(() => ({}));

  assert.equal(response.status, 200, JSON.stringify(body));

  const accessToken = body.accessToken ?? body.token;
  assert.equal(typeof accessToken, "string");

  const setCookieHeader = response.headers.get("set-cookie");

  assert.ok(setCookieHeader);
  assert.match(setCookieHeader, /HttpOnly/i);
  assert.match(setCookieHeader, /Path=\/api\/auth/i);
  assert.match(setCookieHeader, /SameSite=Lax/i);

  const refreshCookie = setCookieHeader.split(";")[0];

  assert.match(refreshCookie, /^urbanize_refresh_token=[A-Fa-f0-9]+$/);

  return {
    accessToken,
    refreshCookie,
  };
}

async function loginMobileWithSession(
  credentials: Credentials,
): Promise<MobileAuthSession> {
  const response = await fetch(`${baseUrl}/api/auth/mobile/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
    }),
  });

  const body = await response.json().catch(() => ({}));

  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(response.headers.get("set-cookie"), null);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/i);

  const accessToken = body.accessToken ?? body.token;
  const refreshToken = body.refreshToken;

  assert.equal(typeof accessToken, "string");
  assert.equal(typeof refreshToken, "string");
  assert.match(refreshToken, /^[A-Fa-f0-9]{128}$/);

  return {
    accessToken,
    refreshToken,
  };
}

async function createUser(
  data: {
    name: string;
    email: string;
    cpf: string;
    role: UserRole;
    municipalityId?: string;
    departmentId?: string;
  },
  passwordHash: string,
  password: string,
): Promise<Credentials> {
  const user = await prisma.user.create({
    data: {
      ...data,
      password: passwordHash,
      isActive: true,
      emailVerifiedAt: data.role === UserRole.CITIZEN ? new Date() : null,
    },
    select: {
      id: true,
      email: true,
    },
  });

  return {
    ...user,
    password,
  };
}

before(async () => {
  server = await new Promise<Server>((resolve, reject) => {
    const candidate = app.listen(0, "127.0.0.1", () => {
      resolve(candidate);
    });

    candidate.once("error", reject);
  });

  const address = server.address();
  assert.ok(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${(address as AddressInfo).port}`;

  const password = "TesteSeguro@123";
  const passwordHash = await hashPassword(password);

  const municipalityA = await prisma.municipality.create({
    data: {
      name: "Município de Teste A",
      state: "GO",
    },
  });

  const municipalityB = await prisma.municipality.create({
    data: {
      name: "Município de Teste B",
      state: "SP",
    },
  });

  municipalityAId = municipalityA.id;
  municipalityBId = municipalityB.id;

  const [departmentA1, departmentA2, departmentB] = await Promise.all([
    prisma.department.create({
      data: {
        name: "Secretaria A1",
        municipalityId: municipalityAId,
      },
    }),
    prisma.department.create({
      data: {
        name: "Secretaria A2",
        municipalityId: municipalityAId,
      },
    }),
    prisma.department.create({
      data: {
        name: "Secretaria B",
        municipalityId: municipalityBId,
      },
    }),
  ]);

  departmentA1Id = departmentA1.id;
  departmentA2Id = departmentA2.id;
  departmentBId = departmentB.id;

  managerA = await createUser(
    {
      name: "Gestor A",
      email: "gestor.a@test.local",
      cpf: "10000000001",
      role: UserRole.MANAGER,
      municipalityId: municipalityAId,
    },
    passwordHash,
    password,
  );

  managerB = await createUser(
    {
      name: "Gestor B",
      email: "gestor.b@test.local",
      cpf: "10000000002",
      role: UserRole.MANAGER,
      municipalityId: municipalityBId,
    },
    passwordHash,
    password,
  );

  departmentManagerA1 = await createUser(
    {
      name: "Responsável A1",
      email: "responsavel.a1@test.local",
      cpf: "10000000003",
      role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: municipalityAId,
      departmentId: departmentA1Id,
    },
    passwordHash,
    password,
  );

  departmentManagerA2 = await createUser(
    {
      name: "Responsável A2",
      email: "responsavel.a2@test.local",
      cpf: "10000000004",
      role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: municipalityAId,
      departmentId: departmentA2Id,
    },
    passwordHash,
    password,
  );

  departmentManagerB = await createUser(
    {
      name: "Responsável B",
      email: "responsavel.b@test.local",
      cpf: "10000000005",
      role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: municipalityBId,
      departmentId: departmentBId,
    },
    passwordHash,
    password,
  );

  executorA1 = await createUser(
    {
      name: "Executor A1",
      email: "executor.a1@test.local",
      cpf: "10000000006",
      role: UserRole.EXECUTOR,
      municipalityId: municipalityAId,
      departmentId: departmentA1Id,
    },
    passwordHash,
    password,
  );

  citizen = await createUser(
    {
      name: "Cidadão de Teste",
      email: "cidadao@test.local",
      cpf: "10000000007",
      role: UserRole.CITIZEN,
    },
    passwordHash,
    password,
  );

  const commonRequestData = {
    description: "Solicitação criada pela suíte de integração",
    latitude: -16.6869,
    longitude: -49.2648,
    street: "Rua de Teste",
    district: "Centro",
    city: "municipio de teste a",
    state: "GO",
    citizenId: citizen.id,
  };

  const [scopedA1, scopedA2, workflow, returnable] = await Promise.all([
    prisma.serviceRequest.create({
      data: {
        ...commonRequestData,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      },
    }),
    prisma.serviceRequest.create({
      data: {
        ...commonRequestData,
        description: "Solicitação exclusiva da Secretaria A2",
        municipalityId: municipalityAId,
        departmentId: departmentA2Id,
        status: ServiceRequestStatus.COMPLETED,
      },
    }),
    prisma.serviceRequest.create({
      data: {
        ...commonRequestData,
        description: "Solicitação para encaminhar e executar",
        municipalityId: municipalityAId,
        status: ServiceRequestStatus.RECEIVED,
      },
    }),
    prisma.serviceRequest.create({
      data: {
        ...commonRequestData,
        description: "Solicitação para devolver ao gestor",
        municipalityId: municipalityAId,
        status: ServiceRequestStatus.RECEIVED,
      },
    }),
  ]);

  await prisma.serviceRequest.create({
    data: {
      ...commonRequestData,
      description: "Solicitação exclusiva do Município B",
      city: "municipio de teste b",
      state: "SP",
      municipalityId: municipalityBId,
      departmentId: departmentBId,
      status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    },
  });

  scopedRequestA1Id = scopedA1.id;
  scopedRequestA2Id = scopedA2.id;
  workflowRequestId = workflow.id;
  returnRequestId = returnable.id;

  managerAToken = await login(managerA);
  managerBToken = await login(managerB);
  departmentManagerA1Token = await login(departmentManagerA1);
  departmentManagerA2Token = await login(departmentManagerA2);
  executorA1Token = await login(executorA1);
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });
  }

  await prisma.$disconnect();
});

describe("fluxo de secretarias", { concurrency: false }, () => {
  it("permite cidadão com endereço em um município abrir solicitação em outro município ativo", async () => {
    const password = "CidadaoOutroMunicipio@123";
    const passwordHash = await hashPassword(password);

    const crossMunicipalityCitizen = await createUser(
      {
        name: "Cidadão Cross Município",
        email: "cidadao.cross.municipio@test.local",
        cpf: "10000000999",
        role: UserRole.CITIZEN,
      },
      passwordHash,
      password,
    );

    await prisma.citizenAddress.create({
      data: {
        userId: crossMunicipalityCitizen.id,
        street: "Rua do Município A",
        district: "Centro",
        city: "Município de Teste A",
        state: "GO",
        zipCode: "74000000",
        latitude: -16.6869,
        longitude: -49.2648,
      },
    });

    const categoryB = await prisma.serviceCategory.create({
      data: {
        name: "Serviço Cross Município",
        normalizedName: "servico cross municipio",
        municipalityId: municipalityBId,
        departmentId: departmentBId,
      },
    });

    const citizenToken = await login(crossMunicipalityCitizen);

    let createdRequestId: string | undefined;
    let createdRequestBody: any;

    try {
      const result = await api(
        "/api/service-requests",
        citizenRequestOptions(citizenToken, {
          categoryId: categoryB.id,
          description:
            "Solicitação criada em município diferente do endereço do cidadão",
          filename: "cross-municipality.png",
          city: "Município de Teste B",
          state: "SP",
        }),
      );

      assert.equal(result.httpStatus, 201, JSON.stringify(result.body));

      createdRequestId = result.body.id;
      createdRequestBody = result.body;

      const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
        where: {
          id: createdRequestId,
        },
        select: {
          citizenId: true,
          municipalityId: true,
          departmentId: true,
          categoryId: true,
          city: true,
          state: true,
          status: true,
        },
      });

      assert.equal(persistedRequest.citizenId, crossMunicipalityCitizen.id);

      assert.equal(persistedRequest.municipalityId, municipalityBId);

      assert.equal(persistedRequest.departmentId, departmentBId);

      assert.equal(persistedRequest.categoryId, categoryB.id);

      assert.equal(persistedRequest.city, "município de teste b");

      assert.equal(persistedRequest.state, "SP");

      assert.equal(
        persistedRequest.status,
        ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      );

      const savedAddress = await prisma.citizenAddress.findUniqueOrThrow({
        where: {
          userId: crossMunicipalityCitizen.id,
        },
      });

      assert.equal(savedAddress.city, "Município de Teste A");
      assert.equal(savedAddress.state, "GO");
    } finally {
      if (createdRequestId) {
        await removeCitizenRequestUploads(createdRequestBody);

        await prisma.serviceRequestHistory.deleteMany({
          where: {
            serviceRequestId: createdRequestId,
          },
        });

        await prisma.serviceRequestImage.deleteMany({
          where: {
            serviceRequestId: createdRequestId,
          },
        });

        await prisma.serviceRequest.deleteMany({
          where: {
            id: createdRequestId,
          },
        });
      }

      await prisma.serviceCategory.deleteMany({
        where: {
          id: categoryB.id,
        },
      });

      await prisma.refreshToken.deleteMany({
        where: {
          userId: crossMunicipalityCitizen.id,
        },
      });

      await prisma.user.deleteMany({
        where: {
          id: crossMunicipalityCitizen.id,
        },
      });
    }
  });

  it("exige data de nascimento e bloqueia cidadãos menores de 18 anos", async () => {
    const referenceDate = new Date();
    const exactAdultBirthDate = new Date(
      Date.UTC(
        referenceDate.getUTCFullYear() - 18,
        referenceDate.getUTCMonth(),
        referenceDate.getUTCDate(),
      ),
    )
      .toISOString()
      .slice(0, 10);

    const underageBirthDate = new Date(
      Date.UTC(
        referenceDate.getUTCFullYear() - 17,
        referenceDate.getUTCMonth(),
        referenceDate.getUTCDate(),
      ),
    )
      .toISOString()
      .slice(0, 10);

    const fixtureEmails = [
      "cidadao.sem.nascimento@test.local",
      "cidadao.menor.idade@test.local",
      "cidadao.dezoito.anos@test.local",
    ];

    const fixtureCpfs = [cpfFixture("199999994"), cpfFixture("199999995"), cpfFixture("199999996")];

    const basePayload = {
      name: "Cidadão Maioridade",
      password: "MaioridadeSegura@123",
    };

    try {
      const missingBirthDateResult = await api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...basePayload,
          email: fixtureEmails[0],
          cpf: fixtureCpfs[0],
        }),
      });

      assert.equal(
        missingBirthDateResult.httpStatus,
        400,
        JSON.stringify(missingBirthDateResult.body),
      );
      assert.ok(
        missingBirthDateResult.body.errors.some(
          (error: { field: string }) => error.field === "birthDate",
        ),
      );

      const underageResult = await api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...basePayload,
          email: fixtureEmails[1],
          cpf: fixtureCpfs[1],
          birthDate: underageBirthDate,
        }),
      });

      assert.equal(
        underageResult.httpStatus,
        400,
        JSON.stringify(underageResult.body),
      );
      assert.ok(
        underageResult.body.errors.some(
          (error: { field: string; message: string }) =>
            error.field === "birthDate" && error.message.includes("18 anos"),
        ),
      );

      const exactAdultResult = await api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...basePayload,
          email: fixtureEmails[2],
          cpf: fixtureCpfs[2],
          birthDate: exactAdultBirthDate,
        }),
      });

      assert.equal(
        exactAdultResult.httpStatus,
        201,
        JSON.stringify(exactAdultResult.body),
      );

      const exactAdultPendingRegistration =
        await prisma.pendingCitizenRegistration.findUnique({
          where: {
            email: fixtureEmails[2],
          },
        });

      assert.ok(exactAdultPendingRegistration?.birthDate);
      assert.equal(
        exactAdultPendingRegistration.birthDate.toISOString().slice(0, 10),
        exactAdultBirthDate,
      );
    } finally {
      await prisma.pendingCitizenRegistration.deleteMany({
        where: {
          OR: [{ email: { in: fixtureEmails } }, { cpf: { in: fixtureCpfs } }],
        },
      });

      await prisma.user.deleteMany({
        where: {
          OR: [{ email: { in: fixtureEmails } }, { cpf: { in: fixtureCpfs } }],
        },
      });
    }
  });

  it("confirma o e-mail antes de criar o cidadão e inicia a sessão mobile", async () => {
    const email = "cidadao.verificacao.email@test.local";
    const cpf = cpfFixture("199999991");
    const password = "EmailSeguro@123";
    const verificationCode = "123456";

    await prisma.pendingCitizenRegistration.deleteMany({
      where: {
        OR: [{ email }, { cpf }],
      },
    });

    await prisma.user.deleteMany({
      where: {
        OR: [{ email }, { cpf }],
      },
    });

    try {
      const registerResult = await api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Cidadão Verificação",
          email,
          password,
          phone: "62999999999",
          cpf,
          birthDate: "2000-01-15",
        }),
      });

      assert.equal(
        registerResult.httpStatus,
        201,
        JSON.stringify(registerResult.body),
      );

      assert.equal(registerResult.body.email, email);
      assert.equal(registerResult.body.expiresInSeconds, 600);
      assert.equal(registerResult.body.resendAvailableInSeconds, 60);

      const userBeforeVerification = await prisma.user.findUnique({
        where: {
          email,
        },
      });

      assert.equal(userBeforeVerification, null);

      const pendingRegistration =
        await prisma.pendingCitizenRegistration.findUnique({
          where: {
            email,
          },
        });

      assert.ok(pendingRegistration);
      assert.match(pendingRegistration.codeHash, /^[a-f0-9]{64}$/);
      assert.notEqual(pendingRegistration.codeHash, verificationCode);
      assert.equal(pendingRegistration.attempts, 0);

      const pendingLoginResult = await api("/api/auth/mobile/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          password,
        }),
      });

      assert.equal(
        pendingLoginResult.httpStatus,
        403,
        JSON.stringify(pendingLoginResult.body),
      );

      await prisma.pendingCitizenRegistration.update({
        where: {
          email,
        },
        data: {
          codeHash: hashEmailVerificationCode(email, verificationCode),
          attempts: 0,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });

      const verifyResult = await api("/api/auth/mobile/verify-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          code: verificationCode,
        }),
      });

      assert.equal(
        verifyResult.httpStatus,
        200,
        JSON.stringify(verifyResult.body),
      );

      assert.equal(verifyResult.body.nextStep, "ADDRESS_SETUP");
      assert.equal(typeof verifyResult.body.accessToken, "string");
      assert.match(verifyResult.body.refreshToken, /^[A-Fa-f0-9]{128}$/);
      assert.equal(verifyResult.body.user.role, UserRole.CITIZEN);

      const verifiedUser = await prisma.user.findUnique({
        where: {
          email,
        },
      });

      assert.ok(verifiedUser);
      assert.ok(verifiedUser.emailVerifiedAt instanceof Date);

      const pendingAfterVerification =
        await prisma.pendingCitizenRegistration.findUnique({
          where: {
            email,
          },
        });

      assert.equal(pendingAfterVerification, null);

      const reuseResult = await api("/api/auth/mobile/verify-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          code: verificationCode,
        }),
      });

      assert.equal(
        reuseResult.httpStatus,
        400,
        JSON.stringify(reuseResult.body),
      );
    } finally {
      const createdUser = await prisma.user.findUnique({
        where: {
          email,
        },
        select: {
          id: true,
        },
      });

      if (createdUser) {
        await prisma.refreshToken.deleteMany({
          where: {
            userId: createdUser.id,
          },
        });

        await prisma.user.delete({
          where: {
            id: createdUser.id,
          },
        });
      }

      await prisma.pendingCitizenRegistration.deleteMany({
        where: {
          OR: [{ email }, { cpf }],
        },
      });
    }
  });

  it("bloqueia o código após cinco tentativas inválidas", async () => {
    const email = "cidadao.verificacao.tentativas@test.local";
    const cpf = cpfFixture("199999992");
    const password = "TentativasSeguro@123";
    const correctCode = "123456";

    try {
      const registerResult = await api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Cidadão Tentativas",
          email,
          password,
          cpf,
          birthDate: "2000-01-15",
        }),
      });

      assert.equal(
        registerResult.httpStatus,
        201,
        JSON.stringify(registerResult.body),
      );

      await prisma.pendingCitizenRegistration.update({
        where: {
          email,
        },
        data: {
          codeHash: hashEmailVerificationCode(email, correctCode),
          attempts: 0,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const result = await api("/api/auth/mobile/verify-email", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email,
            code: "000000",
          }),
        });

        assert.equal(
          result.httpStatus,
          attempt < 5 ? 400 : 429,
          JSON.stringify(result.body),
        );
      }

      const blockedRegistration =
        await prisma.pendingCitizenRegistration.findUniqueOrThrow({
          where: {
            email,
          },
        });

      assert.equal(blockedRegistration.attempts, 5);

      const correctCodeAfterBlock = await api("/api/auth/mobile/verify-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          code: correctCode,
        }),
      });

      assert.equal(
        correctCodeAfterBlock.httpStatus,
        429,
        JSON.stringify(correctCodeAfterBlock.body),
      );

      assert.equal(
        await prisma.user.count({
          where: {
            email,
          },
        }),
        0,
      );
    } finally {
      await prisma.pendingCitizenRegistration.deleteMany({
        where: {
          OR: [{ email }, { cpf }],
        },
      });

      await prisma.user.deleteMany({
        where: {
          OR: [{ email }, { cpf }],
        },
      });
    }
  });

  it("reenvia um código expirado, invalida o anterior e reinicia as tentativas", async () => {
    const email = "cidadao.verificacao.reenvio@test.local";
    const cpf = cpfFixture("199999993");
    const password = "ReenvioSeguro@123";
    const expiredCode = "000000";
    const unknownEmail = "cadastro.inexistente.reenvio@test.local";

    try {
      const registerResult = await api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Cidadão Reenvio",
          email,
          password,
          cpf,
          birthDate: "2000-01-15",
        }),
      });

      assert.equal(
        registerResult.httpStatus,
        201,
        JSON.stringify(registerResult.body),
      );

      const expiredCodeHash = hashEmailVerificationCode(email, expiredCode);

      await prisma.pendingCitizenRegistration.update({
        where: {
          email,
        },
        data: {
          codeHash: expiredCodeHash,
          attempts: 4,
          expiresAt: new Date(Date.now() - 1000),
          resendAvailableAt: new Date(Date.now() - 1000),
        },
      });

      const expiredResult = await api("/api/auth/mobile/verify-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          code: expiredCode,
        }),
      });

      assert.equal(
        expiredResult.httpStatus,
        400,
        JSON.stringify(expiredResult.body),
      );

      const resendResult = await api(
        "/api/auth/mobile/resend-verification-code",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email,
          }),
        },
      );

      assert.equal(
        resendResult.httpStatus,
        200,
        JSON.stringify(resendResult.body),
      );

      const unknownEmailResend = await api(
        "/api/auth/mobile/resend-verification-code",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email: unknownEmail,
          }),
        },
      );

      assert.equal(
        unknownEmailResend.httpStatus,
        200,
        JSON.stringify(unknownEmailResend.body),
      );
      assert.equal(unknownEmailResend.body.message, resendResult.body.message);
      assert.equal(unknownEmailResend.body.email, unknownEmail);
      assert.equal(
        unknownEmailResend.body.expiresInSeconds,
        resendResult.body.expiresInSeconds,
      );
      assert.equal(
        unknownEmailResend.body.resendAvailableInSeconds,
        resendResult.body.resendAvailableInSeconds,
      );

      assert.equal(
        await prisma.pendingCitizenRegistration.count({
          where: {
            email: unknownEmail,
          },
        }),
        0,
      );

      const registrationAfterResend =
        await prisma.pendingCitizenRegistration.findUniqueOrThrow({
          where: {
            email,
          },
        });

      assert.equal(registrationAfterResend.attempts, 0);
      assert.notEqual(registrationAfterResend.codeHash, expiredCodeHash);
      assert.ok(registrationAfterResend.expiresAt > new Date());
      assert.ok(registrationAfterResend.resendAvailableAt > new Date());

      const immediateResend = await api(
        "/api/auth/mobile/resend-verification-code",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            email,
          }),
        },
      );

      assert.equal(
        immediateResend.httpStatus,
        429,
        JSON.stringify(immediateResend.body),
      );

      const previousCodeResult = await api("/api/auth/mobile/verify-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          code: expiredCode,
        }),
      });

      assert.equal(
        previousCodeResult.httpStatus,
        400,
        JSON.stringify(previousCodeResult.body),
      );

      const finalPendingRegistration =
        await prisma.pendingCitizenRegistration.findUniqueOrThrow({
          where: {
            email,
          },
        });

      assert.equal(finalPendingRegistration.attempts, 1);
    } finally {
      await prisma.pendingCitizenRegistration.deleteMany({
        where: {
          OR: [{ email }, { email: unknownEmail }, { cpf }],
        },
      });

      await prisma.user.deleteMany({
        where: {
          OR: [{ email }, { email: unknownEmail }, { cpf }],
        },
      });
    }
  });

  it("exige autenticação no dashboard da secretaria", async () => {
    const result = await api("/api/dashboard/department/stats");

    assert.equal(result.httpStatus, 401);
  });

  it("rejeita gestor municipal no dashboard da secretaria", async () => {
    const result = await api("/api/dashboard/department/stats", {
      headers: authHeaders(managerAToken),
    });

    assert.equal(result.httpStatus, 403, JSON.stringify(result.body));
  });

  it("isola os indicadores por secretaria", async () => {
    const result = await api("/api/dashboard/department/stats", {
      headers: authHeaders(departmentManagerA1Token),
    });

    assert.equal(result.httpStatus, 200, JSON.stringify(result.body));
    assert.equal(result.body.department.id, departmentA1Id);
    assert.equal(result.body.totalRequests, 1);
    assert.equal(result.body.forwardedToDepartment, 1);
    assert.equal(result.body.activeExecutors, 1);
    assert.deepEqual(
      result.body.latestRequests.map((item: { id: string }) => item.id),
      [scopedRequestA1Id],
    );
  });

  it("lista secretarias somente do município autenticado", async () => {
    const [resultA, resultB] = await Promise.all([
      api("/api/departments?limit=100", {
        headers: authHeaders(managerAToken),
      }),
      api("/api/departments?limit=100", {
        headers: authHeaders(managerBToken),
      }),
    ]);

    assert.equal(resultA.httpStatus, 200, JSON.stringify(resultA.body));
    assert.equal(resultB.httpStatus, 200, JSON.stringify(resultB.body));
    assert.equal(resultA.body.meta.total, 2);
    assert.equal(resultB.body.meta.total, 1);
  });

  it("limita o mapa do responsável à própria secretaria e bloqueia o executor", async () => {
    const [secretariaA1, secretariaA2, executor] = await Promise.all([
      api("/api/service-requests/map?" + new URLSearchParams({
        departmentId: departmentA2Id,
        municipalityId: municipalityBId,
      }), { headers: authHeaders(departmentManagerA1Token) }),
      api("/api/service-requests/map", {
        headers: authHeaders(departmentManagerA2Token),
      }),
      api("/api/service-requests/map", {
        headers: authHeaders(executorA1Token),
      }),
    ]);

    assert.equal(secretariaA1.httpStatus, 200, JSON.stringify(secretariaA1.body));
    assert.equal(secretariaA2.httpStatus, 200, JSON.stringify(secretariaA2.body));
    assert.deepEqual(
      secretariaA1.body.map((item: { id: string }) => item.id),
      [scopedRequestA1Id],
    );
    assert.deepEqual(
      secretariaA2.body.map((item: { id: string }) => item.id),
      [scopedRequestA2Id],
    );
    assert.equal(executor.httpStatus, 403);
  });

  it("lista pontos do mapa no escopo municipal sem expor dados do cidadão", async () => {
    const [resultA, resultB] = await Promise.all([
      api("/api/service-requests/map", {
        headers: authHeaders(managerAToken),
      }),
      api("/api/service-requests/map", {
        headers: authHeaders(managerBToken),
      }),
    ]);

    assert.equal(resultA.httpStatus, 200, JSON.stringify(resultA.body));
    assert.equal(resultB.httpStatus, 200, JSON.stringify(resultB.body));

    assert.ok(Array.isArray(resultA.body));
    assert.ok(Array.isArray(resultB.body));

    for (const point of [...resultA.body, ...resultB.body]) {
      assert.equal(typeof point.latitude, "number");
      assert.equal(typeof point.longitude, "number");
    }

    assert.ok(
      resultA.body.every(
        (item: { city: string }) => item.city === "municipio de teste a",
      ),
    );

    assert.ok(
      resultB.body.every(
        (item: { city: string }) => item.city === "municipio de teste b",
      ),
    );

    const municipalityARequestIds = new Set(
      resultA.body.map((item: { id: string }) => item.id),
    );

    assert.ok(
      resultB.body.every(
        (item: { id: string }) => !municipalityARequestIds.has(item.id),
      ),
    );

    const departmentPoint = resultA.body.find(
      (item: { id: string }) => item.id === scopedRequestA1Id,
    );

    assert.ok(departmentPoint);

    assert.deepEqual(
      Object.keys(departmentPoint).sort(),
      [
        "categoryId",
        "categoryName",
        "city",
        "createdAt",
        "department",
        "departmentId",
        "district",
        "id",
        "latitude",
        "longitude",
        "municipalityRegion",
        "priority",
        "status",
      ].sort(),
    );

    assert.equal(departmentPoint.priority, ServiceRequestPriority.NORMAL);

    assert.equal(
      departmentPoint.municipalityRegion,
      null,
    );

    assert.equal(departmentPoint.departmentId, departmentA1Id);

    assert.deepEqual(departmentPoint.department, {
      id: departmentA1Id,
      name: "Secretaria A1",
    });

    assert.equal(
      Object.prototype.hasOwnProperty.call(departmentPoint, "citizen"),
      false,
    );

    assert.equal(
      Object.prototype.hasOwnProperty.call(departmentPoint, "citizenId"),
      false,
    );
  });

  it("distingue Outros de categorias legadas sem vínculo no filtro do mapa", async () => {
    const baseRequestData = {
      latitude: -16.6869,
      longitude: -49.2648,
      street: "Rua das Categorias Legadas",
      district: "Centro",
      city: "municipio de teste a",
      state: "GO",
      municipalityId: municipalityAId,
    };
    const legacyRequest = await prisma.serviceRequest.create({
      data: {
        ...baseRequestData,
        description: "Solicitação antiga sem vínculo com categoria dinâmica",
        categoryName: "Iluminação pública",
      },
    });
    const manualRequest = await prisma.serviceRequest.create({
      data: {
        ...baseRequestData,
        description: "Solicitação manual cadastrada como Outros",
        categoryName: "Outros",
      },
    });

    try {
      const response = await api("/api/service-requests/map?categoryId=OTHER", {
        headers: authHeaders(managerAToken),
      });

      assert.equal(response.httpStatus, 200, JSON.stringify(response.body));

      const requestIds = new Set(
        response.body.map((request: { id: string }) => request.id),
      );

      assert.equal(requestIds.has(manualRequest.id), true);
      assert.equal(requestIds.has(legacyRequest.id), false);
      assert.equal(
        response.body.every(
          (request: { categoryId: string | null; categoryName: string }) =>
            request.categoryId === null && request.categoryName === "Outros",
        ),
        true,
      );
    } finally {
      await prisma.serviceRequest.deleteMany({
        where: {
          id: {
            in: [legacyRequest.id, manualRequest.id],
          },
        },
      });
    }
  });

  it("isola a listagem de solicitações por secretaria", async () => {
    const result = await api("/api/service-requests?limit=100", {
      headers: authHeaders(departmentManagerA1Token),
    });

    assert.equal(result.httpStatus, 200, JSON.stringify(result.body));
    assert.deepEqual(
      result.body.data.map((item: { id: string }) => item.id),
      [scopedRequestA1Id],
    );
    assert.ok(
      !result.body.data.some(
        (item: { id: string }) => item.id === scopedRequestA2Id,
      ),
    );
  });

  it("encaminha, atribui e inicia uma solicitação no escopo correto", async () => {
    const prematureForward = await api(
      `/api/service-requests/${workflowRequestId}/forward-to-department`,
      jsonOptions("PATCH", managerAToken, {
        departmentId: departmentA1Id,
      }),
    );

    assert.equal(
      prematureForward.httpStatus,
      409,
      JSON.stringify(prematureForward.body),
    );
    assert.equal(
      prematureForward.body.message,
      "Não é possível encaminhar solicitações que não estejam em análise",
    );

    const unchangedAfterPrematureForward =
      await prisma.serviceRequest.findUniqueOrThrow({
        where: {
          id: workflowRequestId,
        },
        select: {
          status: true,
          departmentId: true,
          forwardedById: true,
          forwardedAt: true,
        },
      });

    assert.deepEqual(unchangedAfterPrematureForward, {
      status: ServiceRequestStatus.RECEIVED,
      departmentId: null,
      forwardedById: null,
      forwardedAt: null,
    });

    assert.equal(
      await prisma.serviceRequestHistory.count({
        where: {
          serviceRequestId: workflowRequestId,
        },
      }),
      0,
    );

    const analyzed = await api(
      `/api/service-requests/${workflowRequestId}/status`,
      jsonOptions("PATCH", managerAToken, {
        status: ServiceRequestStatus.IN_ANALYSIS,
        note: "Solicitação analisada pela suíte de integração",
      }),
    );

    assert.equal(analyzed.httpStatus, 200, JSON.stringify(analyzed.body));
    assert.equal(analyzed.body.status, ServiceRequestStatus.IN_ANALYSIS);

    const forwarded = await api(
      `/api/service-requests/${workflowRequestId}/forward-to-department`,
      jsonOptions("PATCH", managerAToken, {
        departmentId: departmentA1Id,
        note: "Encaminhada pela suíte de integração",
      }),
    );

    assert.equal(forwarded.httpStatus, 200, JSON.stringify(forwarded.body));
    assert.equal(
      forwarded.body.status,
      ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    );
    assert.equal(forwarded.body.departmentId, departmentA1Id);

    const crossDepartmentAssignment = await api(
      `/api/service-requests/${workflowRequestId}/assign-executor`,
      jsonOptions("PATCH", departmentManagerA2Token, {
        executorIds: [executorA1.id],
      }),
    );

    assert.equal(
      crossDepartmentAssignment.httpStatus,
      403,
      JSON.stringify(crossDepartmentAssignment.body),
    );

    const assigned = await api(
      `/api/service-requests/${workflowRequestId}/assign-executor`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        executorIds: [executorA1.id],
      }),
    );

    assert.equal(assigned.httpStatus, 200, JSON.stringify(assigned.body));
    assert.equal(
      assigned.body.status,
      ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    );
    assert.equal(
      await prisma.serviceRequestExecutor.count({
        where: { serviceRequestId: workflowRequestId },
      }),
      1,
    );

    const executorList = await api(
      "/api/service-requests/executor/my?limit=100",
      {
        headers: authHeaders(executorA1Token),
      },
    );

    assert.equal(
      executorList.httpStatus,
      200,
      JSON.stringify(executorList.body),
    );
    assert.ok(
      executorList.body.data.some(
        (item: { id: string }) => item.id === workflowRequestId,
      ),
    );

    const started = await api(
      `/api/service-requests/${workflowRequestId}/status`,
      jsonOptions("PATCH", executorA1Token, {
        status: ServiceRequestStatus.IN_PROGRESS,
        note: "Execução iniciada pela suíte",
      }),
    );

    assert.equal(started.httpStatus, 200, JSON.stringify(started.body));
    assert.equal(started.body.status, ServiceRequestStatus.IN_PROGRESS);
  });

  it("serializa encaminhamentos concorrentes sem duplicar histórico", async () => {
    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar encaminhamento concorrente",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua do Encaminhamento Concorrente",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        status: ServiceRequestStatus.IN_ANALYSIS,
      },
    });

    const results = await Promise.all([
      api(
        `/api/service-requests/${serviceRequest.id}/forward-to-department`,
        jsonOptions("PATCH", managerAToken, {
          departmentId: departmentA1Id,
          note: "Encaminhamento concorrente A",
        }),
      ),
      api(
        `/api/service-requests/${serviceRequest.id}/forward-to-department`,
        jsonOptions("PATCH", managerAToken, {
          departmentId: departmentA1Id,
          note: "Encaminhamento concorrente B",
        }),
      ),
    ]);

    const successfulResults = results.filter(
      (result) => result.httpStatus === 200,
    );
    const conflictResults = results.filter(
      (result) => result.httpStatus === 409,
    );

    assert.equal(successfulResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults[0].body.success, false);

    assert.ok(
      !/prisma|constraint|internal|interno/i.test(
        JSON.stringify(conflictResults[0].body),
      ),
    );

    const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        departmentId: true,
        forwardedById: true,
        _count: {
          select: {
            histories: true,
            executors: true,
          },
        },
      },
    });

    assert.equal(
      persistedRequest.status,
      ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    );
    assert.equal(persistedRequest.departmentId, departmentA1Id);
    assert.equal(persistedRequest.forwardedById, managerA.id);
    assert.equal(persistedRequest._count.histories, 1);
    assert.equal(persistedRequest._count.executors, 0);

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(histories.length, 1);
    assert.equal(histories[0].oldStatus, ServiceRequestStatus.IN_ANALYSIS);
    assert.equal(
      histories[0].newStatus,
      ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    );
  });

  it("devolve a solicitação e remove o vínculo com a secretaria", async () => {
    const analyzed = await api(
      `/api/service-requests/${returnRequestId}/status`,
      jsonOptions("PATCH", managerAToken, {
        status: ServiceRequestStatus.IN_ANALYSIS,
        note: "Solicitação analisada antes do encaminhamento",
      }),
    );

    assert.equal(analyzed.httpStatus, 200, JSON.stringify(analyzed.body));
    assert.equal(analyzed.body.status, ServiceRequestStatus.IN_ANALYSIS);

    const forwarded = await api(
      `/api/service-requests/${returnRequestId}/forward-to-department`,
      jsonOptions("PATCH", managerAToken, {
        departmentId: departmentA1Id,
      }),
    );

    assert.equal(forwarded.httpStatus, 200, JSON.stringify(forwarded.body));

    const returned = await api(
      `/api/service-requests/${returnRequestId}/return-to-manager`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        reason: "A secretaria não possui competência para este atendimento",
      }),
    );

    assert.equal(returned.httpStatus, 200, JSON.stringify(returned.body));
    assert.equal(returned.body.status, ServiceRequestStatus.RETURNED);
    assert.equal(returned.body.departmentId, null);
  });

  it("serializa devoluções concorrentes e remove executores uma única vez", async () => {
    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar devolução concorrente",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Devolução Concorrente",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        forwardedById: managerA.id,
        forwardedAt: new Date(),
        status: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    const results = await Promise.all([
      api(
        `/api/service-requests/${serviceRequest.id}/return-to-manager`,
        jsonOptions("PATCH", departmentManagerA1Token, {
          reason:
            "Devolução concorrente A porque o atendimento não pertence à secretaria",
        }),
      ),
      api(
        `/api/service-requests/${serviceRequest.id}/return-to-manager`,
        jsonOptions("PATCH", departmentManagerA1Token, {
          reason:
            "Devolução concorrente B porque o atendimento não pertence à secretaria",
        }),
      ),
    ]);

    const successfulResults = results.filter(
      (result) => result.httpStatus === 200,
    );
    const conflictResults = results.filter(
      (result) => result.httpStatus === 409,
    );

    assert.equal(successfulResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults[0].body.success, false);

    assert.ok(
      !/prisma|constraint|internal|interno/i.test(
        JSON.stringify(conflictResults[0].body),
      ),
    );

    const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        departmentId: true,
        returnedReason: true,
        _count: {
          select: {
            histories: true,
            executors: true,
          },
        },
      },
    });

    assert.equal(persistedRequest.status, ServiceRequestStatus.RETURNED);
    assert.equal(persistedRequest.departmentId, null);
    assert.ok(persistedRequest.returnedReason);
    assert.equal(persistedRequest._count.histories, 1);
    assert.equal(persistedRequest._count.executors, 0);

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(histories.length, 1);
    assert.equal(
      histories[0].oldStatus,
      ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    );
    assert.equal(histories[0].newStatus, ServiceRequestStatus.RETURNED);
  });

  it("serializa inícios concorrentes sem duplicar histórico", async () => {
    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar início concorrente",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua do Início Concorrente",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    const results = await Promise.all([
      api(
        `/api/service-requests/${serviceRequest.id}/status`,
        jsonOptions("PATCH", executorA1Token, {
          status: ServiceRequestStatus.IN_PROGRESS,
          note: "Início concorrente A",
        }),
      ),
      api(
        `/api/service-requests/${serviceRequest.id}/status`,
        jsonOptions("PATCH", executorA1Token, {
          status: ServiceRequestStatus.IN_PROGRESS,
          note: "Início concorrente B",
        }),
      ),
    ]);

    const successfulResults = results.filter(
      (result) => result.httpStatus === 200,
    );
    const conflictResults = results.filter(
      (result) => result.httpStatus === 409,
    );

    assert.equal(successfulResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults[0].body.success, false);

    assert.ok(
      !/prisma|constraint|internal|interno/i.test(
        JSON.stringify(conflictResults[0].body),
      ),
    );

    const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        _count: {
          select: {
            histories: true,
            executors: true,
          },
        },
      },
    });

    assert.equal(persistedRequest.status, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(persistedRequest._count.histories, 1);
    assert.equal(persistedRequest._count.executors, 1);

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(histories.length, 1);
    assert.equal(
      histories[0].oldStatus,
      ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    );
    assert.equal(histories[0].newStatus, ServiceRequestStatus.IN_PROGRESS);
  });

  it("serializa aprovação e rejeição concorrentes da mesma conclusão", async () => {
    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar revisão concorrente",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Revisão Concorrente",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    await prisma.serviceRequestCompletion.create({
      data: {
        serviceRequestId: serviceRequest.id,
        attemptNumber: 1,
        executorId: executorA1.id,
        status: ServiceRequestCompletionStatus.PENDING,
        note: "Conclusão aguardando revisão concorrente",
        images: {
          create: {
            imageUrl:
              "/uploads/service-request-completions/revisao-concorrente.png",
          },
        },
      },
    });

    const results = await Promise.all([
      api(
        `/api/service-requests/${serviceRequest.id}/validate-completion`,
        jsonOptions("PATCH", departmentManagerA1Token, {
          note: "Aprovação enviada de forma concorrente",
        }),
      ),
      api(
        `/api/service-requests/${serviceRequest.id}/reject-completion`,
        jsonOptions("PATCH", departmentManagerA1Token, {
          reason:
            "Rejeição concorrente porque a comprovação precisa ser refeita",
        }),
      ),
    ]);

    const successfulResults = results.filter(
      (result) => result.httpStatus === 200,
    );
    const conflictResults = results.filter(
      (result) => result.httpStatus === 409,
    );

    assert.equal(successfulResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults[0].body.success, false);

    assert.ok(
      !/prisma|constraint|internal|interno/i.test(
        JSON.stringify(conflictResults[0].body),
      ),
    );

    const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        completedValidatedById: true,
        _count: {
          select: {
            histories: true,
            executors: true,
            completions: true,
          },
        },
      },
    });

    const persistedCompletion =
      await prisma.serviceRequestCompletion.findFirstOrThrow({
        where: {
          serviceRequestId: serviceRequest.id,
        },
        include: {
          images: true,
        },
      });

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(persistedRequest._count.histories, 1);
    assert.equal(persistedRequest._count.executors, 1);
    assert.equal(persistedRequest._count.completions, 1);
    assert.equal(persistedCompletion.images.length, 1);
    assert.equal(persistedCompletion.reviewedById, departmentManagerA1.id);
    assert.ok(persistedCompletion.reviewedAt);
    assert.equal(histories.length, 1);
    assert.equal(
      histories[0].oldStatus,
      ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
    );

    if (persistedRequest.status === ServiceRequestStatus.COMPLETED) {
      assert.equal(
        persistedCompletion.status,
        ServiceRequestCompletionStatus.APPROVED,
      );
      assert.equal(
        persistedRequest.completedValidatedById,
        departmentManagerA1.id,
      );
      assert.equal(histories[0].newStatus, ServiceRequestStatus.COMPLETED);
      assert.equal(persistedCompletion.rejectionReason, null);
    } else {
      assert.equal(persistedRequest.status, ServiceRequestStatus.IN_PROGRESS);
      assert.equal(
        persistedCompletion.status,
        ServiceRequestCompletionStatus.REJECTED,
      );
      assert.equal(persistedRequest.completedValidatedById, null);
      assert.equal(histories[0].newStatus, ServiceRequestStatus.IN_PROGRESS);
      assert.ok(persistedCompletion.rejectionReason);
    }
  });

  it("impede gestor de outro município de alterar o responsável", async () => {
    const result = await api(
      `/api/users/department-managers/${departmentManagerA1.id}/status`,
      jsonOptions("PATCH", managerBToken, { isActive: false }),
    );

    assert.equal(result.httpStatus, 403, JSON.stringify(result.body));
  });

  it("não revive access ou refresh antigos após inativar e reativar o responsável", async () => {
    const statusPath = `/api/users/department-managers/${departmentManagerA1.id}/status`;

    const oldSession = await loginWithSession(departmentManagerA1);

    const deactivated = await api(
      statusPath,
      jsonOptions("PATCH", managerAToken, {
        isActive: false,
      }),
    );

    assert.equal(deactivated.httpStatus, 200, JSON.stringify(deactivated.body));

    const activated = await api(
      statusPath,
      jsonOptions("PATCH", managerAToken, {
        isActive: true,
      }),
    );

    assert.equal(activated.httpStatus, 200, JSON.stringify(activated.body));

    const storedUser = await prisma.user.findUniqueOrThrow({
      where: {
        id: departmentManagerA1.id,
      },
      select: {
        sessionVersion: true,
      },
    });

    assert.equal(storedUser.sessionVersion, 2);

    const oldAccessResult = await api("/api/dashboard/department/stats", {
      headers: authHeaders(oldSession.accessToken),
    });

    assert.equal(
      oldAccessResult.httpStatus,
      401,
      JSON.stringify(oldAccessResult.body),
    );
    assert.equal(oldAccessResult.body.message, "Sessão inválida ou expirada");

    const oldRefreshResult = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: oldSession.refreshCookie,
      },
    });

    assert.equal(
      oldRefreshResult.httpStatus,
      401,
      JSON.stringify(oldRefreshResult.body),
    );
    assert.equal(
      oldRefreshResult.body.message,
      "Sessão expirada. Faça login novamente.",
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: departmentManagerA1.id,
          revokedAt: null,
        },
      }),
      0,
    );

    const newSession = await loginWithSession(departmentManagerA1);

    departmentManagerA1Token = newSession.accessToken;

    const newAccessResult = await api("/api/dashboard/department/stats", {
      headers: authHeaders(departmentManagerA1Token),
    });

    assert.equal(
      newAccessResult.httpStatus,
      200,
      JSON.stringify(newAccessResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: departmentManagerA1.id,
          revokedAt: null,
        },
      }),
      1,
    );
  });

  it("mantém o responsável do outro município fora do escopo", async () => {
    const result = await api(
      `/api/users/department-managers/${departmentManagerB.id}/status`,
      jsonOptions("PATCH", managerAToken, { isActive: false }),
    );

    assert.equal(result.httpStatus, 403, JSON.stringify(result.body));
  });

  it("confirma retries offline sem duplicar a conclusão e rejeita versão ou conta incorreta", async () => {
    const request = await prisma.serviceRequest.create({
      data: {
        description: "Conclusão registrada sem conexão",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua de Teste",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: { create: { executorId: executorA1.id, assignedById: departmentManagerA1.id } },
      },
    });
    const completionId = randomUUID();
    const endpoint = `/api/service-requests/${request.id}/complete`;
    function submit(ownerId: string, updatedAt: string) {
      const body = new FormData();
      body.set("clientCompletionId", completionId);
      body.set("completionOwnerId", ownerId);
      body.set("requestUpdatedAt", updatedAt);
      body.set("note", "Observação salva offline");
      return api(endpoint, { method: "PATCH", headers: authHeaders(executorA1Token), body });
    }

    const date = request.updatedAt.toISOString();
    assert.equal((await submit(randomUUID(), date)).httpStatus, 403);
    assert.equal((await submit(executorA1.id, new Date(0).toISOString())).httpStatus, 409);
    const first = await submit(executorA1.id, date);
    assert.equal(first.httpStatus, 200, JSON.stringify(first.body));
    assert.equal(first.body.completion.id, completionId);

    const replay = await submit(executorA1.id, date);
    assert.equal(replay.httpStatus, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.completionId, completionId);
    assert.equal(await prisma.serviceRequestCompletion.count({ where: { serviceRequestId: request.id } }), 1);
    assert.equal(await prisma.serviceRequestHistory.count({ where: { serviceRequestId: request.id } }), 1);
  });

  it("preserva tentativas e evidências após rejeição e aprovação", async (context) => {
    const filesBefore = new Set(await listCompletionUploadFiles());

    context.after(async () => {
      const currentFiles = await listCompletionUploadFiles();
      const testFiles = currentFiles.filter((file) => !filesBefore.has(file));

      await Promise.all(
        testFiles.map((file) =>
          fs
            .unlink(path.join(completionUploadDirectory, file))
            .catch(() => undefined),
        ),
      );

      assert.deepEqual(
        await listCompletionUploadFiles(),
        [...filesBefore].sort(),
      );
    });

    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar conclusão e retrabalho",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Conclusão",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    const invalidSignature = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotoOptions(executorA1Token, {
        note: "Arquivo com assinatura inválida",
        content: Buffer.from("isto não é uma imagem", "utf8"),
      }),
    );

    assert.equal(
      invalidSignature.httpStatus,
      400,
      JSON.stringify(invalidSignature.body),
    );
    assert.equal(invalidSignature.body.message, "Tipo de arquivo invalido");
    assert.equal(
      await prisma.serviceRequestCompletion.count({
        where: { serviceRequestId: serviceRequest.id },
      }),
      0,
    );
    assert.deepEqual(
      await listCompletionUploadFiles(),
      [...filesBefore].sort(),
    );

    const firstSubmission = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotoOptions(executorA1Token, {
        note: "Primeira tentativa de conclusão",
        filename: "primeira-tentativa.png",
      }),
    );

    assert.equal(
      firstSubmission.httpStatus,
      200,
      JSON.stringify(firstSubmission.body),
    );
    assert.equal(
      firstSubmission.body.status,
      ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
    );
    assert.equal(firstSubmission.body.completion.attemptNumber, 1);
    assert.equal(
      firstSubmission.body.completion.status,
      ServiceRequestCompletionStatus.PENDING,
    );
    assert.equal(firstSubmission.body.completion.images.length, 1);
    assert.match(
      firstSubmission.body.completion.images[0].imageUrl,
      /^\/uploads\/service-request-completions\/[a-zA-Z0-9_-]+\.png$/,
    );

    const filesAfterFirstSubmission = await listCompletionUploadFiles();
    assert.equal(filesAfterFirstSubmission.length, filesBefore.size + 1);

    const completionBeforeCrossDepartment =
      await prisma.serviceRequestCompletion.findFirstOrThrow({
        where: {
          serviceRequestId: serviceRequest.id,
          attemptNumber: 1,
        },
      });

    const historyCountBeforeCrossDepartment =
      await prisma.serviceRequestHistory.count({
        where: { serviceRequestId: serviceRequest.id },
      });

    const crossDepartmentValidation = await api(
      `/api/service-requests/${serviceRequest.id}/validate-completion`,
      jsonOptions("PATCH", departmentManagerA2Token, {
        note: "Tentativa de validação por outra secretaria",
      }),
    );

    assert.equal(
      crossDepartmentValidation.httpStatus,
      404,
      JSON.stringify(crossDepartmentValidation.body),
    );

    const completionAfterCrossDepartment =
      await prisma.serviceRequestCompletion.findFirstOrThrow({
        where: {
          serviceRequestId: serviceRequest.id,
          attemptNumber: 1,
        },
      });

    assert.deepEqual(
      completionAfterCrossDepartment,
      completionBeforeCrossDepartment,
    );
    assert.equal(
      await prisma.serviceRequestHistory.count({
        where: { serviceRequestId: serviceRequest.id },
      }),
      historyCountBeforeCrossDepartment,
    );
    assert.deepEqual(
      await listCompletionUploadFiles(),
      filesAfterFirstSubmission,
    );

    const rejectionReason =
      "A evidência não demonstra completamente o serviço executado";

    const rejected = await api(
      `/api/service-requests/${serviceRequest.id}/reject-completion`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        reason: rejectionReason,
      }),
    );

    assert.equal(rejected.httpStatus, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.status, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(
      rejected.body.completion.status,
      ServiceRequestCompletionStatus.REJECTED,
    );
    assert.equal(rejected.body.completion.rejectionReason, rejectionReason);

    const secondSubmission = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotoOptions(executorA1Token, {
        note: "Segunda tentativa após o retrabalho",
        filename: "segunda-tentativa.png",
      }),
    );

    assert.equal(
      secondSubmission.httpStatus,
      200,
      JSON.stringify(secondSubmission.body),
    );
    assert.equal(
      secondSubmission.body.status,
      ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
    );
    assert.equal(secondSubmission.body.completion.attemptNumber, 2);
    assert.equal(
      secondSubmission.body.completion.status,
      ServiceRequestCompletionStatus.PENDING,
    );

    const approved = await api(
      `/api/service-requests/${serviceRequest.id}/validate-completion`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        note: "Retrabalho validado pela secretaria",
      }),
    );

    assert.equal(approved.httpStatus, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.status, ServiceRequestStatus.COMPLETED);
    assert.equal(
      approved.body.completion.status,
      ServiceRequestCompletionStatus.APPROVED,
    );

    const attempts = await prisma.serviceRequestCompletion.findMany({
      where: { serviceRequestId: serviceRequest.id },
      orderBy: { attemptNumber: "asc" },
      include: { images: true },
    });

    assert.deepEqual(
      attempts.map((attempt) => ({
        attemptNumber: attempt.attemptNumber,
        status: attempt.status,
        imageCount: attempt.images.length,
      })),
      [
        {
          attemptNumber: 1,
          status: ServiceRequestCompletionStatus.REJECTED,
          imageCount: 1,
        },
        {
          attemptNumber: 2,
          status: ServiceRequestCompletionStatus.APPROVED,
          imageCount: 1,
        },
      ],
    );

    assert.equal(attempts[0].reviewedById, departmentManagerA1.id);
    assert.equal(attempts[0].rejectionReason, rejectionReason);
    assert.equal(attempts[1].reviewedById, departmentManagerA1.id);
    assert.equal(attempts[1].rejectionReason, null);

    const finalServiceRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: { id: serviceRequest.id },
    });

    assert.equal(finalServiceRequest.status, ServiceRequestStatus.COMPLETED);
    assert.equal(
      finalServiceRequest.completedValidatedById,
      departmentManagerA1.id,
    );
    assert.ok(finalServiceRequest.completedValidatedAt);

    const history = await prisma.serviceRequestHistory.findMany({
      where: { serviceRequestId: serviceRequest.id },
      orderBy: { createdAt: "asc" },
    });

    assert.deepEqual(
      history.map((item) => [item.oldStatus, item.newStatus]),
      [
        [
          ServiceRequestStatus.IN_PROGRESS,
          ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        ],
        [
          ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
          ServiceRequestStatus.IN_PROGRESS,
        ],
        [
          ServiceRequestStatus.IN_PROGRESS,
          ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
        ],
        [
          ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
          ServiceRequestStatus.COMPLETED,
        ],
      ],
    );

    assert.equal(
      (await listCompletionUploadFiles()).length,
      filesBefore.size + 2,
    );
  });

  it("serializa envios concorrentes sem duplicar tentativa ou arquivo", async (context) => {
    const filesBefore = new Set(await listCompletionUploadFiles());

    context.after(async () => {
      const currentFiles = await listCompletionUploadFiles();
      const testFiles = currentFiles.filter((file) => !filesBefore.has(file));

      await Promise.all(
        testFiles.map((file) =>
          fs
            .unlink(path.join(completionUploadDirectory, file))
            .catch(() => undefined),
        ),
      );

      assert.deepEqual(
        await listCompletionUploadFiles(),
        [...filesBefore].sort(),
      );
    });

    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar conclusão concorrente",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Concorrência",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    const results = await Promise.all([
      api(
        `/api/service-requests/${serviceRequest.id}/complete`,
        completionPhotoOptions(executorA1Token, {
          note: "Envio concorrente A",
          filename: "concorrente-a.png",
        }),
      ),
      api(
        `/api/service-requests/${serviceRequest.id}/complete`,
        completionPhotoOptions(executorA1Token, {
          note: "Envio concorrente B",
          filename: "concorrente-b.png",
        }),
      ),
    ]);

    const successfulResults = results.filter(
      (result) => result.httpStatus === 200,
    );
    const conflictResults = results.filter(
      (result) => result.httpStatus === 409,
    );

    assert.equal(successfulResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults.length, 1, JSON.stringify(results));

    assert.deepEqual(conflictResults[0].body, {
      success: false,
      message: "A solicitação não está disponível para envio da conclusão",
    });

    const serializedConflict = JSON.stringify(conflictResults[0].body);

    assert.ok(
      !/prisma|unique|constraint|service_request_completions/i.test(
        serializedConflict,
      ),
    );

    const attempts = await prisma.serviceRequestCompletion.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
      include: {
        images: true,
      },
    });

    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].attemptNumber, 1);
    assert.equal(attempts[0].status, ServiceRequestCompletionStatus.PENDING);
    assert.equal(attempts[0].images.length, 1);

    const persistedServiceRequest =
      await prisma.serviceRequest.findUniqueOrThrow({
        where: {
          id: serviceRequest.id,
        },
      });

    assert.equal(
      persistedServiceRequest.status,
      ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
    );

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(histories.length, 1);
    assert.equal(histories[0].oldStatus, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(
      histories[0].newStatus,
      ServiceRequestStatus.WAITING_DEPARTMENT_VALIDATION,
    );

    const filesAfterConcurrentSubmissions = await listCompletionUploadFiles();
    const filesCreatedByTest = filesAfterConcurrentSubmissions.filter(
      (file) => !filesBefore.has(file),
    );

    assert.equal(filesCreatedByTest.length, 1);

    const persistedFilename = attempts[0].images[0].imageUrl.split("/").pop();

    assert.equal(filesCreatedByTest[0], persistedFilename);
  });

  it("rejeita tipos e limites de upload sem deixar arquivos órfãos", async (context) => {
    const filesBefore = new Set(await listCompletionUploadFiles());

    context.after(async () => {
      const currentFiles = await listCompletionUploadFiles();
      const testFiles = currentFiles.filter((file) => !filesBefore.has(file));

      await Promise.all(
        testFiles.map((file) =>
          fs
            .unlink(path.join(completionUploadDirectory, file))
            .catch(() => undefined),
        ),
      );

      assert.deepEqual(
        await listCompletionUploadFiles(),
        [...filesBefore].sort(),
      );
    });

    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar limites de upload",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua dos Uploads",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    const assertRequestUnchanged = async () => {
      const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
        where: {
          id: serviceRequest.id,
        },
        select: {
          status: true,
          _count: {
            select: {
              completions: true,
              histories: true,
            },
          },
        },
      });

      assert.equal(persistedRequest.status, ServiceRequestStatus.IN_PROGRESS);
      assert.equal(persistedRequest._count.completions, 0);
      assert.equal(persistedRequest._count.histories, 0);
      assert.deepEqual(
        await listCompletionUploadFiles(),
        [...filesBefore].sort(),
      );
    };

    const mixedFiles = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotosOptions(
        executorA1Token,
        [
          {
            filename: "arquivo-valido.png",
            mimeType: "image/png",
          },
          {
            content: Buffer.from("arquivo inválido", "utf8"),
            filename: "arquivo-invalido.txt",
            mimeType: "text/plain",
          },
        ],
        "Mistura de arquivo válido e inválido",
      ),
    );

    assert.equal(mixedFiles.httpStatus, 400, JSON.stringify(mixedFiles.body));
    assert.equal(
      mixedFiles.body.message,
      "Tipo de arquivo inválido: as fotos devem ser JPG, PNG ou WEBP",
    );

    await assertRequestUnchanged();

    const tooManyFiles = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotosOptions(
        executorA1Token,
        Array.from({ length: 6 }, (_, index) => ({
          filename: `foto-${index + 1}.png`,
          mimeType: "image/png",
        })),
        "Quantidade acima do limite",
      ),
    );

    assert.equal(
      tooManyFiles.httpStatus,
      400,
      JSON.stringify(tooManyFiles.body),
    );
    assert.equal(tooManyFiles.body.message, "Upload invalido");

    await assertRequestUnchanged();

    const oversizedImage = Buffer.alloc(5 * 1024 * 1024 + 1, 0);

    validPng.subarray(0, 8).copy(oversizedImage, 0);

    const oversizedFile = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotosOptions(
        executorA1Token,
        [
          {
            content: oversizedImage,
            filename: "arquivo-grande.png",
            mimeType: "image/png",
          },
        ],
        "Arquivo acima de cinco megabytes",
      ),
    );

    assert.equal(
      oversizedFile.httpStatus,
      400,
      JSON.stringify(oversizedFile.body),
    );
    assert.equal(
      oversizedFile.body.message,
      "Arquivo excede o tamanho maximo permitido",
    );

    await assertRequestUnchanged();

    const tooManyPixels = await api(
      `/api/service-requests/${serviceRequest.id}/complete`,
      completionPhotosOptions(
        executorA1Token,
        [
          {
            content: pngWithDeclaredDimensions(5001, 5000),
            filename: "arquivo-pixels.png",
            mimeType: "image/png",
          },
        ],
        "Arquivo com dimensões declaradas acima do limite",
      ),
    );

    assert.equal(
      tooManyPixels.httpStatus,
      400,
      JSON.stringify(tooManyPixels.body),
    );
    assert.equal(tooManyPixels.body.message, "Imagem invalida");

    await assertRequestUnchanged();
  });

  it("remove arquivos finais da conclusão quando a persistência falha após a sanitização", async (context) => {
    const temporaryFilesBefore = new Set(await listTemporaryUploadFiles());
    const sentinelFileName = `sentinel-completion-${randomUUID()}.png`;
    const sentinelPath = path.join(
      completionUploadDirectory,
      sentinelFileName,
    );

    await fs.writeFile(sentinelPath, validPng);

    const filesBeforeWithSentinel = new Set(
      await listCompletionUploadFiles(),
    );

    context.after(async () => {
      await fs.unlink(sentinelPath).catch(() => undefined);
    });

    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar falha de persistência",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Persistência",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: {
          create: {
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        },
      },
    });

    const result = await withPrismaTransactionFailure(
      async () => {
        const currentFiles = await listCompletionUploadFiles();

        assert.equal(
          countFilesOutsideBaseline(currentFiles, filesBeforeWithSentinel),
          2,
          "a sanitização deve gravar os arquivos finais antes da falha de persistência",
        );
        assert.equal(
          countFilesOutsideBaseline(
            await listTemporaryUploadFiles(),
            temporaryFilesBefore,
          ),
          0,
          "arquivos temporários não devem sobreviver até a persistência",
        );
      },
      () =>
        api(
          `/api/service-requests/${serviceRequest.id}/complete`,
          completionPhotosOptions(
            executorA1Token,
            [
              {
                filename: "persistencia-conclusao-a.png",
                mimeType: "image/png",
              },
              {
                filename: "persistencia-conclusao-b.png",
                mimeType: "image/png",
              },
            ],
            "Conclusão com falha sintética de persistência",
          ),
        ),
    );

    assert.equal(result.httpStatus, 500, JSON.stringify(result.body));
    assert.equal(result.body.message, "Erro interno do servidor");

    const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        _count: {
          select: {
            completions: true,
            histories: true,
          },
        },
      },
    });

    assert.equal(persistedRequest.status, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(persistedRequest._count.completions, 0);
    assert.equal(persistedRequest._count.histories, 0);
    await fs.access(sentinelPath);
    assert.equal(
      countFilesOutsideBaseline(
        await listCompletionUploadFiles(),
        filesBeforeWithSentinel,
      ),
      0,
      "a falha de persistência não deve deixar arquivos finais órfãos",
    );
    assert.equal(
      countFilesOutsideBaseline(
        await listTemporaryUploadFiles(),
        temporaryFilesBefore,
      ),
      0,
      "a falha de persistência não deve deixar arquivos temporários",
    );
  });

  it("sincroniza a equipe e retorna à secretaria ao remover o último executor", async () => {
    const extraExecutorPassword = "ExecutorExtra@123";

    const extraExecutor = await createUser(
      {
        name: "Executor A1 Extra",
        email: "executor.a1.extra@test.local",
        cpf: "10000000008",
        role: UserRole.EXECUTOR,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
      },
      await hashPassword(extraExecutorPassword),
      extraExecutorPassword,
    );

    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar sincronização da equipe",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Equipe",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      },
    });

    const duplicatedExecutors = await api(
      `/api/service-requests/${serviceRequest.id}/assign-executor`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        executorIds: [executorA1.id, executorA1.id],
      }),
    );

    assert.equal(
      duplicatedExecutors.httpStatus,
      400,
      JSON.stringify(duplicatedExecutors.body),
    );
    assert.equal(
      duplicatedExecutors.body.message,
      "Não repita executores na atribuição",
    );

    const crossDepartmentAssignment = await api(
      `/api/service-requests/${serviceRequest.id}/assign-executor`,
      jsonOptions("PATCH", departmentManagerA2Token, {
        executorIds: [executorA1.id],
      }),
    );

    assert.equal(
      crossDepartmentAssignment.httpStatus,
      403,
      JSON.stringify(crossDepartmentAssignment.body),
    );

    assert.equal(
      await prisma.serviceRequestExecutor.count({
        where: {
          serviceRequestId: serviceRequest.id,
        },
      }),
      0,
    );
    assert.equal(
      await prisma.serviceRequestHistory.count({
        where: {
          serviceRequestId: serviceRequest.id,
        },
      }),
      0,
    );

    const assigned = await api(
      `/api/service-requests/${serviceRequest.id}/assign-executor`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        executorIds: [executorA1.id, extraExecutor.id],
      }),
    );

    assert.equal(assigned.httpStatus, 200, JSON.stringify(assigned.body));
    assert.equal(
      assigned.body.status,
      ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    );
    assert.deepEqual(
      assigned.body.executors
        .map((item: { executorId: string }) => item.executorId)
        .sort(),
      [executorA1.id, extraExecutor.id].sort(),
    );

    const synchronized = await api(
      `/api/service-requests/${serviceRequest.id}/assign-executor`,
      jsonOptions("PATCH", departmentManagerA1Token, {
        executorIds: [executorA1.id],
      }),
    );

    assert.equal(
      synchronized.httpStatus,
      200,
      JSON.stringify(synchronized.body),
    );
    assert.equal(
      synchronized.body.status,
      ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
    );
    assert.deepEqual(
      synchronized.body.executors.map(
        (item: { executorId: string }) => item.executorId,
      ),
      [executorA1.id],
    );

    const linksAfterSynchronization =
      await prisma.serviceRequestExecutor.findMany({
        where: {
          serviceRequestId: serviceRequest.id,
        },
      });

    assert.equal(linksAfterSynchronization.length, 1);
    assert.equal(linksAfterSynchronization[0].executorId, executorA1.id);

    const removedLastExecutor = await api(
      `/api/service-requests/${serviceRequest.id}/executors/${executorA1.id}`,
      jsonOptions("DELETE", departmentManagerA1Token),
    );

    assert.equal(
      removedLastExecutor.httpStatus,
      200,
      JSON.stringify(removedLastExecutor.body),
    );
    assert.equal(
      removedLastExecutor.body.message,
      "Executor removido da solicitação com sucesso",
    );

    const finalRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        _count: {
          select: {
            executors: true,
            histories: true,
          },
        },
      },
    });

    assert.equal(
      finalRequest.status,
      ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
    );
    assert.equal(finalRequest._count.executors, 0);
    assert.equal(finalRequest._count.histories, 3);

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
      orderBy: {
        createdAt: "asc",
      },
    });

    assert.deepEqual(
      histories.map((history) => [history.oldStatus, history.newStatus]),
      [
        [
          ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
          ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
        ],
        [
          ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
          ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
        ],
        [
          ServiceRequestStatus.ASSIGNED_TO_EXECUTOR,
          ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
        ],
      ],
    );
  });

  it("preserva um executor em remoções concorrentes durante o andamento", async () => {
    const extraExecutorPassword = "ExecutorConcorrente@123";

    const extraExecutor = await createUser(
      {
        name: "Executor A1 Concorrente",
        email: "executor.a1.concorrente@test.local",
        cpf: "10000000009",
        role: UserRole.EXECUTOR,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
      },
      await hashPassword(extraExecutorPassword),
      extraExecutorPassword,
    );

    const serviceRequest = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar remoções concorrentes",
        latitude: -16.6869,
        longitude: -49.2648,
        street: "Rua da Remoção Concorrente",
        district: "Centro",
        city: "municipio de teste a",
        state: "GO",
        citizenId: citizen.id,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
        status: ServiceRequestStatus.IN_PROGRESS,
        executors: {
          create: [
            {
              executorId: executorA1.id,
              assignedById: departmentManagerA1.id,
            },
            {
              executorId: extraExecutor.id,
              assignedById: departmentManagerA1.id,
            },
          ],
        },
      },
    });

    const executorIds = [executorA1.id, extraExecutor.id];

    const results = await Promise.all(
      executorIds.map((executorId) =>
        api(
          `/api/service-requests/${serviceRequest.id}/executors/${executorId}`,
          jsonOptions("DELETE", departmentManagerA1Token),
        ),
      ),
    );

    const successfulResults = results.filter(
      (result) => result.httpStatus === 200,
    );
    const conflictResults = results.filter(
      (result) => result.httpStatus === 409,
    );

    assert.equal(successfulResults.length, 1, JSON.stringify(results));
    assert.equal(conflictResults.length, 1, JSON.stringify(results));

    assert.deepEqual(conflictResults[0].body, {
      success: false,
      message:
        "Não é possível remover o último executor de uma solicitação em andamento",
    });

    const successfulRemovalIndex = results.findIndex(
      (result) => result.httpStatus === 200,
    );
    const removedExecutorId = executorIds[successfulRemovalIndex];

    const remainingLinks = await prisma.serviceRequestExecutor.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(remainingLinks.length, 1);
    assert.notEqual(remainingLinks[0].executorId, removedExecutorId);

    const remainingExecutorId = remainingLinks[0].executorId;

    const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        _count: {
          select: {
            histories: true,
            executors: true,
          },
        },
      },
    });

    assert.equal(persistedRequest.status, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(persistedRequest._count.executors, 1);
    assert.equal(persistedRequest._count.histories, 1);

    const histories = await prisma.serviceRequestHistory.findMany({
      where: {
        serviceRequestId: serviceRequest.id,
      },
    });

    assert.equal(histories.length, 1);
    assert.equal(histories[0].oldStatus, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(histories[0].newStatus, ServiceRequestStatus.IN_PROGRESS);

    const crossDepartmentRemoval = await api(
      `/api/service-requests/${serviceRequest.id}/executors/${remainingExecutorId}`,
      jsonOptions("DELETE", departmentManagerA2Token),
    );

    assert.equal(
      crossDepartmentRemoval.httpStatus,
      403,
      JSON.stringify(crossDepartmentRemoval.body),
    );

    const lastExecutorRemoval = await api(
      `/api/service-requests/${serviceRequest.id}/executors/${remainingExecutorId}`,
      jsonOptions("DELETE", departmentManagerA1Token),
    );

    assert.equal(
      lastExecutorRemoval.httpStatus,
      409,
      JSON.stringify(lastExecutorRemoval.body),
    );
    assert.equal(
      lastExecutorRemoval.body.message,
      "Não é possível remover o último executor de uma solicitação em andamento",
    );

    const finalRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: serviceRequest.id,
      },
      select: {
        status: true,
        _count: {
          select: {
            histories: true,
            executors: true,
          },
        },
      },
    });

    assert.equal(finalRequest.status, ServiceRequestStatus.IN_PROGRESS);
    assert.equal(finalRequest._count.executors, 1);
    assert.equal(finalRequest._count.histories, 1);
  });

  it("invalida sessões de todos os usuários ao desativar a secretaria", async () => {
    const temporaryDepartment = await prisma.department.create({
      data: {
        name: "Secretaria Temporária de Sessão",
        municipalityId: municipalityAId,
      },
    });

    const temporaryPassword = "SecretariaTemporaria@123";
    const temporaryPasswordHash = await hashPassword(temporaryPassword);

    const temporaryDepartmentManager = await createUser(
      {
        name: "Responsável Temporário",
        email: "responsavel.temporario@test.local",
        cpf: "10000000010",
        role: UserRole.DEPARTMENT_MANAGER,
        municipalityId: municipalityAId,
        departmentId: temporaryDepartment.id,
      },
      temporaryPasswordHash,
      temporaryPassword,
    );

    const temporaryExecutor = await createUser(
      {
        name: "Executor Temporário",
        email: "executor.temporario@test.local",
        cpf: "10000000011",
        role: UserRole.EXECUTOR,
        municipalityId: municipalityAId,
        departmentId: temporaryDepartment.id,
      },
      temporaryPasswordHash,
      temporaryPassword,
    );

    const departmentManagerSession = await loginWithSession(
      temporaryDepartmentManager,
    );
    const executorSession = await loginWithSession(temporaryExecutor);

    const deactivated = await api(
      `/api/departments/${temporaryDepartment.id}`,
      jsonOptions("PATCH", managerAToken, {
        isActive: false,
      }),
    );

    assert.equal(deactivated.httpStatus, 200, JSON.stringify(deactivated.body));
    assert.equal(deactivated.body.isActive, false);

    const usersAfterDeactivation = await prisma.user.findMany({
      where: {
        id: {
          in: [temporaryDepartmentManager.id, temporaryExecutor.id],
        },
      },
      select: {
        id: true,
        sessionVersion: true,
      },
    });

    assert.equal(usersAfterDeactivation.length, 2);
    assert.ok(
      usersAfterDeactivation.every((user) => user.sessionVersion === 1),
    );

    const oldDepartmentManagerAccess = await api(
      "/api/dashboard/department/stats",
      {
        headers: authHeaders(departmentManagerSession.accessToken),
      },
    );

    assert.equal(
      oldDepartmentManagerAccess.httpStatus,
      401,
      JSON.stringify(oldDepartmentManagerAccess.body),
    );

    const oldExecutorAccess = await api(
      "/api/service-requests/executor/my?limit=100",
      {
        headers: authHeaders(executorSession.accessToken),
      },
    );

    assert.equal(
      oldExecutorAccess.httpStatus,
      401,
      JSON.stringify(oldExecutorAccess.body),
    );

    const oldDepartmentManagerRefresh = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: departmentManagerSession.refreshCookie,
      },
    });

    const oldExecutorRefresh = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: executorSession.refreshCookie,
      },
    });

    assert.equal(
      oldDepartmentManagerRefresh.httpStatus,
      401,
      JSON.stringify(oldDepartmentManagerRefresh.body),
    );
    assert.equal(
      oldExecutorRefresh.httpStatus,
      401,
      JSON.stringify(oldExecutorRefresh.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: {
            in: [temporaryDepartmentManager.id, temporaryExecutor.id],
          },
          revokedAt: null,
        },
      }),
      0,
    );

    const reactivated = await api(
      `/api/departments/${temporaryDepartment.id}`,
      jsonOptions("PATCH", managerAToken, {
        isActive: true,
      }),
    );

    assert.equal(reactivated.httpStatus, 200, JSON.stringify(reactivated.body));
    assert.equal(reactivated.body.isActive, true);

    const usersAfterReactivation = await prisma.user.findMany({
      where: {
        id: {
          in: [temporaryDepartmentManager.id, temporaryExecutor.id],
        },
      },
      select: {
        id: true,
        sessionVersion: true,
      },
    });

    assert.ok(
      usersAfterReactivation.every((user) => user.sessionVersion === 2),
    );

    const newDepartmentManagerSession = await loginWithSession(
      temporaryDepartmentManager,
    );
    const newExecutorSession = await loginWithSession(temporaryExecutor);

    const newDepartmentManagerAccess = await api(
      "/api/dashboard/department/stats",
      {
        headers: authHeaders(newDepartmentManagerSession.accessToken),
      },
    );

    assert.equal(
      newDepartmentManagerAccess.httpStatus,
      200,
      JSON.stringify(newDepartmentManagerAccess.body),
    );

    const newExecutorAccess = await api(
      "/api/service-requests/executor/my?limit=100",
      {
        headers: authHeaders(newExecutorSession.accessToken),
      },
    );

    assert.equal(
      newExecutorAccess.httpStatus,
      200,
      JSON.stringify(newExecutorAccess.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: {
            in: [temporaryDepartmentManager.id, temporaryExecutor.id],
          },
          revokedAt: null,
        },
      }),
      2,
    );
  });

  it("invalida sessões operacionais ao desativar o município", async () => {
    const password = "MunicipioTemporario@123";
    const passwordHash = await hashPassword(password);

    const admin = await createUser(
      {
        name: "Administrador Municipal de Teste",
        email: "admin.municipio@test.local",
        cpf: "10000000012",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const municipality = await prisma.municipality.create({
      data: {
        name: "Município Temporário de Sessão",
        state: "MG",
        status: MunicipalityStatus.ACTIVE,
      },
    });

    const department = await prisma.department.create({
      data: {
        name: "Secretaria Temporária Municipal",
        municipalityId: municipality.id,
      },
    });

    const manager = await createUser(
      {
        name: "Gestor Municipal Temporário",
        email: "gestor.municipio@test.local",
        cpf: "10000000013",
        role: UserRole.MANAGER,
        municipalityId: municipality.id,
      },
      passwordHash,
      password,
    );

    const departmentManager = await createUser(
      {
        name: "Responsável Municipal Temporário",
        email: "responsavel.municipio@test.local",
        cpf: "10000000014",
        role: UserRole.DEPARTMENT_MANAGER,
        municipalityId: municipality.id,
        departmentId: department.id,
      },
      passwordHash,
      password,
    );

    const executor = await createUser(
      {
        name: "Executor Municipal Temporário",
        email: "executor.municipio@test.local",
        cpf: "10000000015",
        role: UserRole.EXECUTOR,
        municipalityId: municipality.id,
        departmentId: department.id,
      },
      passwordHash,
      password,
    );

    const adminSession = await loginWithSession(admin);

    const operationalUsers = [manager, departmentManager, executor];

    const oldSessions = await Promise.all(
      operationalUsers.map((user) => loginWithSession(user)),
    );

    const deactivated = await api(
      `/api/municipalities/${municipality.id}`,
      jsonOptions("PUT", adminSession.accessToken, {
        status: MunicipalityStatus.INACTIVE,
      }),
    );

    assert.equal(deactivated.httpStatus, 200, JSON.stringify(deactivated.body));
    assert.equal(deactivated.body.status, MunicipalityStatus.INACTIVE);

    const usersAfterDeactivation = await prisma.user.findMany({
      where: {
        id: {
          in: operationalUsers.map((user) => user.id),
        },
      },
      select: {
        id: true,
        sessionVersion: true,
      },
    });

    assert.equal(usersAfterDeactivation.length, 3);
    assert.ok(
      usersAfterDeactivation.every((user) => user.sessionVersion === 1),
    );

    const oldAccessResults = await Promise.all([
      api("/api/departments?limit=10", {
        headers: authHeaders(oldSessions[0].accessToken),
      }),
      api("/api/dashboard/department/stats", {
        headers: authHeaders(oldSessions[1].accessToken),
      }),
      api("/api/service-requests/executor/my?limit=100", {
        headers: authHeaders(oldSessions[2].accessToken),
      }),
    ]);

    assert.ok(
      oldAccessResults.every((result) => result.httpStatus === 401),
      JSON.stringify(oldAccessResults),
    );

    const oldRefreshResults = await Promise.all(
      oldSessions.map((session) =>
        api("/api/auth/refresh", {
          method: "POST",
          headers: {
            Cookie: session.refreshCookie,
          },
        }),
      ),
    );

    assert.ok(
      oldRefreshResults.every((result) => result.httpStatus === 401),
      JSON.stringify(oldRefreshResults),
    );
    assert.ok(
      oldRefreshResults.every(
        (result) =>
          result.body.message === "Sessão expirada. Faça login novamente.",
      ),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: {
            in: operationalUsers.map((user) => user.id),
          },
          revokedAt: null,
        },
      }),
      0,
    );

    const adminStillActive = await api("/api/admin", {
      headers: authHeaders(adminSession.accessToken),
    });

    assert.equal(
      adminStillActive.httpStatus,
      200,
      JSON.stringify(adminStillActive.body),
    );

    const reactivated = await api(
      `/api/municipalities/${municipality.id}`,
      jsonOptions("PUT", adminSession.accessToken, {
        status: MunicipalityStatus.ACTIVE,
      }),
    );

    assert.equal(reactivated.httpStatus, 200, JSON.stringify(reactivated.body));
    assert.equal(reactivated.body.status, MunicipalityStatus.ACTIVE);

    const usersAfterReactivation = await prisma.user.findMany({
      where: {
        id: {
          in: operationalUsers.map((user) => user.id),
        },
      },
      select: {
        id: true,
        sessionVersion: true,
      },
    });

    assert.ok(
      usersAfterReactivation.every((user) => user.sessionVersion === 2),
    );

    const newSessions = await Promise.all(
      operationalUsers.map((user) => loginWithSession(user)),
    );

    const newAccessResults = await Promise.all([
      api("/api/departments?limit=10", {
        headers: authHeaders(newSessions[0].accessToken),
      }),
      api("/api/dashboard/department/stats", {
        headers: authHeaders(newSessions[1].accessToken),
      }),
      api("/api/service-requests/executor/my?limit=100", {
        headers: authHeaders(newSessions[2].accessToken),
      }),
    ]);

    assert.ok(
      newAccessResults.every((result) => result.httpStatus === 200),
      JSON.stringify(newAccessResults),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: {
            in: operationalUsers.map((user) => user.id),
          },
          revokedAt: null,
        },
      }),
      3,
    );
  });

  it("invalida access e refresh ao trocar a própria senha", async () => {
    const currentPassword = "SenhaAtual@123";
    const newPassword = "nova senha longa e segura";

    const user = await createUser(
      {
        name: "Usuário de Troca de Senha",
        email: "troca.senha@test.local",
        cpf: "10000000016",
        role: UserRole.CITIZEN,
      },
      await hashPassword(currentPassword),
      currentPassword,
    );

    const oldSession = await loginWithSession(user);

    const weakPasswordAttempt = await api(
      "/api/me/password",
      jsonOptions("PATCH", oldSession.accessToken, {
        currentPassword,
        newPassword: "12345678",
        confirmNewPassword: "12345678",
      }),
    );

    assert.equal(
      weakPasswordAttempt.httpStatus,
      400,
      JSON.stringify(weakPasswordAttempt.body),
    );

    const userAfterWeakPassword = await prisma.user.findUniqueOrThrow({
      where: {
        id: user.id,
      },
      select: {
        sessionVersion: true,
      },
    });

    assert.equal(userAfterWeakPassword.sessionVersion, 0);
    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: user.id,
          revokedAt: null,
        },
      }),
      1,
    );

    const changed = await api(
      "/api/me/password",
      jsonOptions("PATCH", oldSession.accessToken, {
        currentPassword,
        newPassword,
        confirmNewPassword: newPassword,
      }),
    );

    assert.equal(changed.httpStatus, 200, JSON.stringify(changed.body));
    assert.equal(changed.body.message, "Senha alterada com sucesso");

    const userAfterChange = await prisma.user.findUniqueOrThrow({
      where: {
        id: user.id,
      },
      select: {
        sessionVersion: true,
      },
    });

    assert.equal(userAfterChange.sessionVersion, 1);

    const oldAccessResult = await api("/api/me", {
      headers: authHeaders(oldSession.accessToken),
    });

    assert.equal(
      oldAccessResult.httpStatus,
      401,
      JSON.stringify(oldAccessResult.body),
    );
    assert.equal(oldAccessResult.body.message, "Sessão inválida ou expirada");

    const oldRefreshResult = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: oldSession.refreshCookie,
      },
    });

    assert.equal(
      oldRefreshResult.httpStatus,
      401,
      JSON.stringify(oldRefreshResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: user.id,
          revokedAt: null,
        },
      }),
      0,
    );

    const oldPasswordLogin = await api("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: user.email,
        password: currentPassword,
      }),
    });

    assert.equal(
      oldPasswordLogin.httpStatus,
      401,
      JSON.stringify(oldPasswordLogin.body),
    );
    assert.equal(oldPasswordLogin.body.message, "E-mail ou senha inválidos");

    const newSession = await loginWithSession({
      ...user,
      password: newPassword,
    });

    const newAccessResult = await api("/api/me", {
      headers: authHeaders(newSession.accessToken),
    });

    assert.equal(
      newAccessResult.httpStatus,
      200,
      JSON.stringify(newAccessResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: user.id,
          revokedAt: null,
        },
      }),
      1,
    );
  });

  it("invalida sessões no reset administrativo de senha", async () => {
    const adminPassword = "AdminReset@123";
    const currentUserPassword = "SenhaUsuario@123";
    const newUserPassword = "nova senha administrativa segura";

    const passwordAdmin = await createUser(
      {
        name: "Administrador de Reset",
        email: "admin.reset@test.local",
        cpf: "10000000017",
        role: UserRole.ADMIN,
      },
      await hashPassword(adminPassword),
      adminPassword,
    );

    const targetUser = await createUser(
      {
        name: "Usuário de Reset Administrativo",
        email: "usuario.reset@test.local",
        cpf: "10000000018",
        role: UserRole.CITIZEN,
      },
      await hashPassword(currentUserPassword),
      currentUserPassword,
    );

    const adminSession = await loginWithSession(passwordAdmin);
    const oldUserSession = await loginWithSession(targetUser);

    const weakReset = await api(
      `/api/users/${targetUser.id}/password`,
      jsonOptions("PATCH", adminSession.accessToken, {
        newPassword: "12345678",
      }),
    );

    assert.equal(weakReset.httpStatus, 400, JSON.stringify(weakReset.body));

    const targetAfterWeakReset = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterWeakReset.sessionVersion, 0);
    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetUser.id,
          revokedAt: null,
        },
      }),
      1,
    );

    const selfReset = await api(
      `/api/users/${passwordAdmin.id}/password`,
      jsonOptions("PATCH", adminSession.accessToken, {
        newPassword: "AutoResetNegado@456",
      }),
    );

    assert.equal(selfReset.httpStatus, 403, JSON.stringify(selfReset.body));

    const adminAfterSelfReset = await prisma.user.findUniqueOrThrow({
      where: {
        id: passwordAdmin.id,
      },
      select: {
        sessionVersion: true,
      },
    });

    assert.equal(adminAfterSelfReset.sessionVersion, 0);

    const adminStillActive = await api("/api/admin", {
      headers: authHeaders(adminSession.accessToken),
    });

    assert.equal(
      adminStillActive.httpStatus,
      200,
      JSON.stringify(adminStillActive.body),
    );

    const reset = await api(
      `/api/users/${targetUser.id}/password`,
      jsonOptions("PATCH", adminSession.accessToken, {
        newPassword: newUserPassword,
      }),
    );

    assert.equal(reset.httpStatus, 200, JSON.stringify(reset.body));
    assert.equal(reset.body.id, targetUser.id);
    assert.equal(reset.body.password, undefined);

    const targetAfterReset = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterReset.sessionVersion, 1);

    const oldAccessResult = await api("/api/me", {
      headers: authHeaders(oldUserSession.accessToken),
    });

    assert.equal(
      oldAccessResult.httpStatus,
      401,
      JSON.stringify(oldAccessResult.body),
    );

    const oldRefreshResult = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: oldUserSession.refreshCookie,
      },
    });

    assert.equal(
      oldRefreshResult.httpStatus,
      401,
      JSON.stringify(oldRefreshResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetUser.id,
          revokedAt: null,
        },
      }),
      0,
    );

    const oldPasswordLogin = await api("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: targetUser.email,
        password: currentUserPassword,
      }),
    });

    assert.equal(
      oldPasswordLogin.httpStatus,
      401,
      JSON.stringify(oldPasswordLogin.body),
    );
    assert.equal(oldPasswordLogin.body.message, "E-mail ou senha inválidos");

    const newUserSession = await loginWithSession({
      ...targetUser,
      password: newUserPassword,
    });

    const newAccessResult = await api("/api/me", {
      headers: authHeaders(newUserSession.accessToken),
    });

    assert.equal(
      newAccessResult.httpStatus,
      200,
      JSON.stringify(newAccessResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetUser.id,
          revokedAt: null,
        },
      }),
      1,
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: passwordAdmin.id,
          revokedAt: null,
        },
      }),
      1,
    );
  });

  it("impede vincular administrador a município pela atualização genérica", async () => {
    const password = "AdminMunicipio@123";
    const passwordHash = await hashPassword(password);

    const actorAdmin = await createUser(
      {
        name: "Administrador de Município",
        email: "admin.vinculo.municipio@test.local",
        cpf: "10000000019",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const targetAdmin = await createUser(
      {
        name: "Administrador Alvo de Município",
        email: "admin.alvo.municipio@test.local",
        cpf: "10000000020",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const actorSession = await loginWithSession(actorAdmin);

    const result = await api(
      `/api/users/${targetAdmin.id}`,
      jsonOptions("PATCH", actorSession.accessToken, {
        municipalityId: municipalityAId,
      }),
    );

    assert.equal(result.httpStatus, 400, JSON.stringify(result.body));

    const targetAfterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetAdmin.id,
      },
      select: {
        municipalityId: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterAttempt.municipalityId, null);
    assert.equal(targetAfterAttempt.sessionVersion, 0);
  });

  it("isola a atualização genérica por município", async () => {
    const password = "AtualizacaoMunicipal@123";
    const passwordHash = await hashPassword(password);

    const remoteCitizen = await createUser(
      {
        name: "Cidadão Remoto",
        email: "cidadao.remoto.atualizacao@test.local",
        cpf: "10000000021",
        role: UserRole.CITIZEN,
        municipalityId: municipalityBId,
      },
      passwordHash,
      password,
    );

    const localCitizen = await createUser(
      {
        name: "Cidadão Local",
        email: "cidadao.local.atualizacao@test.local",
        cpf: "10000000022",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      passwordHash,
      password,
    );

    const foreignAttempt = await api(
      `/api/users/${remoteCitizen.id}`,
      jsonOptions("PATCH", managerAToken, {
        name: "Alteração Indevida",
      }),
    );

    assert.equal(
      foreignAttempt.httpStatus,
      403,
      JSON.stringify(foreignAttempt.body),
    );

    const remoteAfterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: remoteCitizen.id,
      },
      select: {
        name: true,
        municipalityId: true,
        sessionVersion: true,
      },
    });

    assert.equal(remoteAfterAttempt.name, "Cidadão Remoto");
    assert.equal(remoteAfterAttempt.municipalityId, municipalityBId);
    assert.equal(remoteAfterAttempt.sessionVersion, 0);

    const municipalityAttempt = await api(
      `/api/users/${localCitizen.id}`,
      jsonOptions("PATCH", managerAToken, {
        municipalityId: municipalityBId,
      }),
    );

    assert.equal(
      municipalityAttempt.httpStatus,
      403,
      JSON.stringify(municipalityAttempt.body),
    );

    const localAfterRejectedMove = await prisma.user.findUniqueOrThrow({
      where: {
        id: localCitizen.id,
      },
      select: {
        name: true,
        municipalityId: true,
        sessionVersion: true,
      },
    });

    assert.equal(localAfterRejectedMove.name, "Cidadão Local");
    assert.equal(localAfterRejectedMove.municipalityId, municipalityAId);
    assert.equal(localAfterRejectedMove.sessionVersion, 0);

    const allowedUpdate = await api(
      `/api/users/${localCitizen.id}`,
      jsonOptions("PATCH", managerAToken, {
        name: "Cidadão Local Atualizado",
      }),
    );

    assert.equal(
      allowedUpdate.httpStatus,
      200,
      JSON.stringify(allowedUpdate.body),
    );
    assert.equal(allowedUpdate.body.name, "Cidadão Local Atualizado");
    assert.equal(allowedUpdate.body.municipalityId, municipalityAId);
  });

  it("rejeita atualização genérica sem campos permitidos", async () => {
    const password = "AtualizacaoVazia@123";
    const passwordHash = await hashPassword(password);

    const targetUser = await createUser(
      {
        name: "Cidadão de Atualização Vazia",
        email: "cidadao.atualizacao.vazia@test.local",
        cpf: "10000000023",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      passwordHash,
      password,
    );

    const beforeAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        name: true,
        municipalityId: true,
        sessionVersion: true,
        updatedAt: true,
      },
    });

    const result = await api(
      `/api/users/${targetUser.id}`,
      jsonOptions("PATCH", managerAToken, {}),
    );

    assert.equal(result.httpStatus, 400, JSON.stringify(result.body));

    const afterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        name: true,
        municipalityId: true,
        sessionVersion: true,
        updatedAt: true,
      },
    });

    assert.deepEqual(afterAttempt, beforeAttempt);
  });

  it("protege a alteração de cargo e invalida sessões", async () => {
    const password = "AlteracaoCargo@123";
    const passwordHash = await hashPassword(password);

    const actorAdmin = await createUser(
      {
        name: "Administrador de Cargo",
        email: "admin.cargo.auditoria@test.local",
        cpf: "10000000024",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const targetUser = await createUser(
      {
        name: "Cidadão de Alteração de Cargo",
        email: "cidadao.cargo.auditoria@test.local",
        cpf: "10000000025",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      passwordHash,
      password,
    );

    const actorSession = await loginWithSession(actorAdmin);
    const oldTargetSession = await loginWithSession(targetUser);

    const managerAttempt = await api(
      `/api/users/${targetUser.id}/role`,
      jsonOptions("PATCH", managerAToken, {
        role: UserRole.ADMIN,
      }),
    );

    assert.equal(
      managerAttempt.httpStatus,
      403,
      JSON.stringify(managerAttempt.body),
    );

    const selfAttempt = await api(
      `/api/users/${actorAdmin.id}/role`,
      jsonOptions("PATCH", actorSession.accessToken, {
        role: UserRole.CITIZEN,
      }),
    );

    assert.equal(selfAttempt.httpStatus, 403, JSON.stringify(selfAttempt.body));

    const operationalAttempt = await api(
      `/api/users/${targetUser.id}/role`,
      jsonOptions("PATCH", actorSession.accessToken, {
        role: UserRole.EXECUTOR,
      }),
    );

    assert.equal(
      operationalAttempt.httpStatus,
      400,
      JSON.stringify(operationalAttempt.body),
    );

    const targetAfterRejectedAttempts = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        role: true,
        municipalityId: true,
        departmentId: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterRejectedAttempts.role, UserRole.CITIZEN);
    assert.equal(targetAfterRejectedAttempts.municipalityId, municipalityAId);
    assert.equal(targetAfterRejectedAttempts.departmentId, null);
    assert.equal(targetAfterRejectedAttempts.sessionVersion, 0);

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetUser.id,
          revokedAt: null,
        },
      }),
      1,
    );

    const validChange = await api(
      `/api/users/${targetUser.id}/role`,
      jsonOptions("PATCH", actorSession.accessToken, {
        role: UserRole.ADMIN,
      }),
    );

    assert.equal(validChange.httpStatus, 200, JSON.stringify(validChange.body));
    assert.equal(validChange.body.role, UserRole.ADMIN);
    assert.equal(validChange.body.municipalityId, null);
    assert.equal(validChange.body.departmentId, null);
    assert.equal(validChange.body.password, undefined);

    const targetAfterValidChange = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        role: true,
        municipalityId: true,
        departmentId: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterValidChange.role, UserRole.ADMIN);
    assert.equal(targetAfterValidChange.municipalityId, null);
    assert.equal(targetAfterValidChange.departmentId, null);
    assert.equal(targetAfterValidChange.sessionVersion, 1);

    const oldAccessResult = await api("/api/me", {
      headers: authHeaders(oldTargetSession.accessToken),
    });

    assert.equal(
      oldAccessResult.httpStatus,
      401,
      JSON.stringify(oldAccessResult.body),
    );

    const oldRefreshResult = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: oldTargetSession.refreshCookie,
      },
    });

    assert.equal(
      oldRefreshResult.httpStatus,
      401,
      JSON.stringify(oldRefreshResult.body),
    );

    const actorStillActive = await api("/api/admin", {
      headers: authHeaders(actorSession.accessToken),
    });

    assert.equal(
      actorStillActive.httpStatus,
      200,
      JSON.stringify(actorStillActive.body),
    );

    const newTargetSession = await loginWithSession(targetUser);

    const promotedUserAccess = await api("/api/admin", {
      headers: authHeaders(newTargetSession.accessToken),
    });

    assert.equal(
      promotedUserAccess.httpStatus,
      200,
      JSON.stringify(promotedUserAccess.body),
    );

    // Simula uma conta administrativa antiga, criada antes da verificação
    // de e-mail, sendo convertida novamente para cidadão.
    await prisma.user.update({
      where: {
        id: targetUser.id,
      },
      data: {
        emailVerifiedAt: null,
      },
    });

    const conversionToCitizen = await api(
      `/api/users/${targetUser.id}/role`,
      jsonOptions("PATCH", actorSession.accessToken, {
        role: UserRole.CITIZEN,
      }),
    );

    assert.equal(
      conversionToCitizen.httpStatus,
      200,
      JSON.stringify(conversionToCitizen.body),
    );
    assert.equal(conversionToCitizen.body.role, UserRole.CITIZEN);

    const convertedCitizen = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        role: true,
        emailVerifiedAt: true,
        sessionVersion: true,
      },
    });

    assert.equal(convertedCitizen.role, UserRole.CITIZEN);
    assert.ok(convertedCitizen.emailVerifiedAt instanceof Date);
    assert.equal(convertedCitizen.sessionVersion, 2);

    const convertedCitizenSession = await loginWithSession(targetUser);

    const convertedCitizenProfile = await api("/api/me", {
      headers: authHeaders(convertedCitizenSession.accessToken),
    });

    assert.equal(
      convertedCitizenProfile.httpStatus,
      200,
      JSON.stringify(convertedCitizenProfile.body),
    );
  });

  it("revalida no service a permissão para alterar cargo", async () => {
    const password = "ServiceCargo@123";

    const targetUser = await createUser(
      {
        name: "Cidadão Alvo do Service de Cargo",
        email: "cidadao.service.cargo@test.local",
        cpf: "10000000026",
        role: UserRole.CITIZEN,
      },
      await hashPassword(password),
      password,
    );

    await assert.rejects(
      () =>
        updateUserRoleService({
          userId: targetUser.id,
          role: UserRole.ADMIN,
          adminId: managerA.id,
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 403);
        assert.equal(error.message, "Acesso negado");
        return true;
      },
    );

    const targetAfterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        role: true,
        municipalityId: true,
        departmentId: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterAttempt.role, UserRole.CITIZEN);
    assert.equal(targetAfterAttempt.municipalityId, null);
    assert.equal(targetAfterAttempt.departmentId, null);
    assert.equal(targetAfterAttempt.sessionVersion, 0);
  });

  it("protege o status administrativo e invalida sessões", async () => {
    const password = "StatusAdministrativo@123";
    const passwordHash = await hashPassword(password);

    const actorAdmin = await createUser(
      {
        name: "Administrador de Status",
        email: "admin.status.auditoria@test.local",
        cpf: "10000000027",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const targetUser = await createUser(
      {
        name: "Cidadão de Status Administrativo",
        email: "cidadao.status.auditoria@test.local",
        cpf: "10000000028",
        role: UserRole.CITIZEN,
      },
      passwordHash,
      password,
    );

    const actorSession = await loginWithSession(actorAdmin);
    const oldTargetSession = await loginWithSession(targetUser);

    const managerAttempt = await api(
      `/api/users/${targetUser.id}/status`,
      jsonOptions("PATCH", managerAToken, {
        isActive: false,
      }),
    );

    assert.equal(
      managerAttempt.httpStatus,
      403,
      JSON.stringify(managerAttempt.body),
    );

    const selfAttempt = await api(
      `/api/users/${actorAdmin.id}/status`,
      jsonOptions("PATCH", actorSession.accessToken, {
        isActive: false,
      }),
    );

    assert.equal(selfAttempt.httpStatus, 403, JSON.stringify(selfAttempt.body));

    const deactivation = await api(
      `/api/users/${targetUser.id}/status`,
      jsonOptions("PATCH", actorSession.accessToken, {
        isActive: false,
      }),
    );

    assert.equal(
      deactivation.httpStatus,
      200,
      JSON.stringify(deactivation.body),
    );
    assert.equal(deactivation.body.isActive, false);
    assert.equal(deactivation.body.password, undefined);

    const targetAfterDeactivation = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        isActive: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterDeactivation.isActive, false);
    assert.equal(targetAfterDeactivation.sessionVersion, 1);

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetUser.id,
          revokedAt: null,
        },
      }),
      0,
    );

    const oldAccessResult = await api("/api/me", {
      headers: authHeaders(oldTargetSession.accessToken),
    });

    assert.equal(
      oldAccessResult.httpStatus,
      401,
      JSON.stringify(oldAccessResult.body),
    );

    const oldRefreshResult = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: oldTargetSession.refreshCookie,
      },
    });

    assert.equal(
      oldRefreshResult.httpStatus,
      401,
      JSON.stringify(oldRefreshResult.body),
    );

    const inactiveLogin = await api("/api/auth/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: targetUser.email,
        password,
      }),
    });

    assert.equal(
      inactiveLogin.httpStatus,
      403,
      JSON.stringify(inactiveLogin.body),
    );

    const repeatedDeactivation = await api(
      `/api/users/${targetUser.id}/status`,
      jsonOptions("PATCH", actorSession.accessToken, {
        isActive: false,
      }),
    );

    assert.equal(
      repeatedDeactivation.httpStatus,
      200,
      JSON.stringify(repeatedDeactivation.body),
    );

    const targetAfterRepeatedDeactivation = await prisma.user.findUniqueOrThrow(
      {
        where: {
          id: targetUser.id,
        },
        select: {
          isActive: true,
          sessionVersion: true,
        },
      },
    );

    assert.equal(targetAfterRepeatedDeactivation.isActive, false);
    assert.equal(targetAfterRepeatedDeactivation.sessionVersion, 1);

    const reactivation = await api(
      `/api/users/${targetUser.id}/status`,
      jsonOptions("PATCH", actorSession.accessToken, {
        isActive: true,
      }),
    );

    assert.equal(
      reactivation.httpStatus,
      200,
      JSON.stringify(reactivation.body),
    );
    assert.equal(reactivation.body.isActive, true);

    const targetAfterReactivation = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        isActive: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterReactivation.isActive, true);
    assert.equal(targetAfterReactivation.sessionVersion, 2);

    const actorStillActive = await api("/api/admin", {
      headers: authHeaders(actorSession.accessToken),
    });

    assert.equal(
      actorStillActive.httpStatus,
      200,
      JSON.stringify(actorStillActive.body),
    );

    const newTargetSession = await loginWithSession(targetUser);

    const newAccessResult = await api("/api/me", {
      headers: authHeaders(newTargetSession.accessToken),
    });

    assert.equal(
      newAccessResult.httpStatus,
      200,
      JSON.stringify(newAccessResult.body),
    );
  });

  it("revalida no service a permissão para alterar status", async () => {
    const password = "ServiceStatus@123";

    const targetUser = await createUser(
      {
        name: "Cidadão Alvo do Service de Status",
        email: "cidadao.service.status@test.local",
        cpf: "10000000029",
        role: UserRole.CITIZEN,
      },
      await hashPassword(password),
      password,
    );

    await assert.rejects(
      () =>
        updateUserStatusService({
          userId: targetUser.id,
          isActive: false,
          adminId: managerA.id,
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 403);
        assert.equal(error.message, "Acesso negado");
        return true;
      },
    );

    const targetAfterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        isActive: true,
        sessionVersion: true,
      },
    });

    assert.equal(targetAfterAttempt.isActive, true);
    assert.equal(targetAfterAttempt.sessionVersion, 0);
  });

  it("protege o reset administrativo também no service", async () => {
    const currentPassword = "ServiceResetAtual@123";
    const newPassword = "ServiceResetNova@456";

    const targetUser = await createUser(
      {
        name: "Cidadão Alvo do Service de Reset",
        email: "cidadao.service.reset@test.local",
        cpf: "10000000030",
        role: UserRole.CITIZEN,
      },
      await hashPassword(currentPassword),
      currentPassword,
    );

    const oldTargetSession = await loginWithSession(targetUser);

    const targetBeforeAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        password: true,
        sessionVersion: true,
      },
    });

    const httpAttempt = await api(
      `/api/users/${targetUser.id}/password`,
      jsonOptions("PATCH", managerAToken, {
        newPassword,
      }),
    );

    assert.equal(httpAttempt.httpStatus, 403, JSON.stringify(httpAttempt.body));

    await assert.rejects(
      () =>
        resetUserPasswordService({
          userId: targetUser.id,
          adminId: managerA.id,
          newPassword,
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 403);
        assert.equal(error.message, "Acesso negado");
        return true;
      },
    );

    const targetAfterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        password: true,
        sessionVersion: true,
      },
    });

    assert.deepEqual(targetAfterAttempt, targetBeforeAttempt);

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetUser.id,
          revokedAt: null,
        },
      }),
      1,
    );

    const oldAccessStillActive = await api("/api/me", {
      headers: authHeaders(oldTargetSession.accessToken),
    });

    assert.equal(
      oldAccessStillActive.httpStatus,
      200,
      JSON.stringify(oldAccessStillActive.body),
    );
  });

  it("revalida no service a identidade de quem atualiza usuários", async () => {
    const password = "ServiceAtualizacao@123";
    const passwordHash = await hashPassword(password);

    const targetA = await createUser(
      {
        name: "Cidadão Alvo A do Service",
        email: "cidadao.service.atualizacao.a@test.local",
        cpf: "10000000031",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      passwordHash,
      password,
    );

    const targetB = await createUser(
      {
        name: "Cidadão Alvo B do Service",
        email: "cidadao.service.atualizacao.b@test.local",
        cpf: "10000000032",
        role: UserRole.CITIZEN,
        municipalityId: municipalityBId,
      },
      passwordHash,
      password,
    );

    await assert.rejects(
      () =>
        updateUserService({
          userId: targetA.id,
          adminId: managerA.id,
          requesterRole: UserRole.ADMIN,
          requesterMunicipalityId: municipalityAId,
          name: "Alteração com Cargo Forjado",
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 403);
        assert.equal(error.message, "Acesso negado");
        return true;
      },
    );

    await assert.rejects(
      () =>
        updateUserService({
          userId: targetB.id,
          adminId: managerA.id,
          requesterRole: UserRole.MANAGER,
          requesterMunicipalityId: municipalityBId,
          name: "Alteração com Município Forjado",
        }),
      (error: unknown) => {
        assert.ok(error instanceof AppError);
        assert.equal(error.statusCode, 403);
        assert.equal(error.message, "Acesso negado");
        return true;
      },
    );

    const [targetAAfterAttempt, targetBAfterAttempt] = await Promise.all([
      prisma.user.findUniqueOrThrow({
        where: {
          id: targetA.id,
        },
        select: {
          name: true,
          municipalityId: true,
          sessionVersion: true,
        },
      }),
      prisma.user.findUniqueOrThrow({
        where: {
          id: targetB.id,
        },
        select: {
          name: true,
          municipalityId: true,
          sessionVersion: true,
        },
      }),
    ]);

    assert.deepEqual(targetAAfterAttempt, {
      name: "Cidadão Alvo A do Service",
      municipalityId: municipalityAId,
      sessionVersion: 0,
    });

    assert.deepEqual(targetBAfterAttempt, {
      name: "Cidadão Alvo B do Service",
      municipalityId: municipalityBId,
      sessionVersion: 0,
    });
  });

  it("serializa alterações concorrentes de cargo e município", async () => {
    const password = "ConcorrenciaUsuario@123";
    const passwordHash = await hashPassword(password);

    const actorAdmin = await createUser(
      {
        name: "Administrador de Concorrência",
        email: "admin.concorrencia.usuario@test.local",
        cpf: "10000000033",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const targetUser = await createUser(
      {
        name: "Cidadão de Concorrência",
        email: "cidadao.concorrencia.usuario@test.local",
        cpf: "10000000034",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      passwordHash,
      password,
    );

    const results = await Promise.allSettled([
      updateUserService({
        userId: targetUser.id,
        adminId: actorAdmin.id,
        requesterRole: UserRole.ADMIN,
        municipalityId: municipalityBId,
      }),
      updateUserRoleService({
        userId: targetUser.id,
        role: UserRole.ADMIN,
        adminId: actorAdmin.id,
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    assert.equal(
      fulfilled.length,
      1,
      `Resultados: ${results.map((result) => result.status).join(", ")}`,
    );
    assert.equal(
      rejected.length,
      1,
      `Resultados: ${results.map((result) => result.status).join(", ")}`,
    );

    const rejectedReason = rejected[0].reason;

    assert.ok(rejectedReason instanceof AppError);
    assert.ok(
      rejectedReason.statusCode === 400 || rejectedReason.statusCode === 409,
    );

    const targetAfterConcurrency = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetUser.id,
      },
      select: {
        role: true,
        municipalityId: true,
        departmentId: true,
        sessionVersion: true,
      },
    });

    const coherentAdmin =
      targetAfterConcurrency.role === UserRole.ADMIN &&
      targetAfterConcurrency.municipalityId === null;

    const coherentCitizen =
      targetAfterConcurrency.role === UserRole.CITIZEN &&
      targetAfterConcurrency.municipalityId === municipalityBId;

    assert.ok(
      coherentAdmin || coherentCitizen,
      JSON.stringify(targetAfterConcurrency),
    );
    assert.equal(targetAfterConcurrency.departmentId, null);
    assert.equal(targetAfterConcurrency.sessionVersion, 1);
  });

  it("move cidadão entre municípios e invalida sessões", async () => {
    const password = "MudancaMunicipio@123";
    const passwordHash = await hashPassword(password);

    const actorAdmin = await createUser(
      {
        name: "Administrador de Mudança Municipal",
        email: "admin.mudanca.municipal@test.local",
        cpf: "10000000035",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const targetCitizen = await createUser(
      {
        name: "Cidadão de Mudança Municipal",
        email: "cidadao.mudanca.municipal@test.local",
        cpf: "10000000036",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      passwordHash,
      password,
    );

    const targetExecutor = await createUser(
      {
        name: "Executor de Mudança Municipal",
        email: "executor.mudanca.municipal@test.local",
        cpf: "10000000037",
        role: UserRole.EXECUTOR,
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
      },
      passwordHash,
      password,
    );

    const actorSession = await loginWithSession(actorAdmin);
    const oldCitizenSession = await loginWithSession(targetCitizen);

    const operationalAttempt = await api(
      `/api/users/${targetExecutor.id}`,
      jsonOptions("PATCH", actorSession.accessToken, {
        municipalityId: municipalityBId,
      }),
    );

    assert.equal(
      operationalAttempt.httpStatus,
      400,
      JSON.stringify(operationalAttempt.body),
    );

    const executorAfterAttempt = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetExecutor.id,
      },
      select: {
        municipalityId: true,
        departmentId: true,
        sessionVersion: true,
      },
    });

    assert.equal(executorAfterAttempt.municipalityId, municipalityAId);
    assert.equal(executorAfterAttempt.departmentId, departmentA1Id);
    assert.equal(executorAfterAttempt.sessionVersion, 0);

    const validMove = await api(
      `/api/users/${targetCitizen.id}`,
      jsonOptions("PATCH", actorSession.accessToken, {
        municipalityId: municipalityBId,
      }),
    );

    assert.equal(validMove.httpStatus, 200, JSON.stringify(validMove.body));
    assert.equal(validMove.body.municipalityId, municipalityBId);
    assert.equal(validMove.body.municipality.id, municipalityBId);
    assert.equal(validMove.body.password, undefined);

    const citizenAfterMove = await prisma.user.findUniqueOrThrow({
      where: {
        id: targetCitizen.id,
      },
      select: {
        role: true,
        municipalityId: true,
        departmentId: true,
        sessionVersion: true,
      },
    });

    assert.equal(citizenAfterMove.role, UserRole.CITIZEN);
    assert.equal(citizenAfterMove.municipalityId, municipalityBId);
    assert.equal(citizenAfterMove.departmentId, null);
    assert.equal(citizenAfterMove.sessionVersion, 1);

    const oldAccessResult = await api("/api/me", {
      headers: authHeaders(oldCitizenSession.accessToken),
    });

    assert.equal(
      oldAccessResult.httpStatus,
      401,
      JSON.stringify(oldAccessResult.body),
    );

    const oldRefreshResult = await api("/api/auth/refresh", {
      method: "POST",
      headers: {
        Cookie: oldCitizenSession.refreshCookie,
      },
    });

    assert.equal(
      oldRefreshResult.httpStatus,
      401,
      JSON.stringify(oldRefreshResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: targetCitizen.id,
          revokedAt: null,
        },
      }),
      0,
    );

    const actorStillActive = await api("/api/admin", {
      headers: authHeaders(actorSession.accessToken),
    });

    assert.equal(
      actorStillActive.httpStatus,
      200,
      JSON.stringify(actorStillActive.body),
    );

    const newCitizenSession = await loginWithSession(targetCitizen);

    const newAccessResult = await api("/api/me", {
      headers: authHeaders(newCitizenSession.accessToken),
    });

    assert.equal(
      newAccessResult.httpStatus,
      200,
      JSON.stringify(newAccessResult.body),
    );
    assert.equal(newAccessResult.body.user.municipalityId, municipalityBId);
  });

  it("trata criação concorrente de secretarias sem duplicar nomes", async () => {
    const results = await Promise.all([
      api(
        "/api/departments",
        jsonOptions("POST", managerAToken, {
          name: "Secretaria Concorrente de Obras",
          description: "Primeira criação concorrente",
        }),
      ),
      api(
        "/api/departments",
        jsonOptions("POST", managerAToken, {
          name: "SECRETARIA CONCORRENTE DE OBRAS",
          description: "Segunda criação concorrente",
        }),
      ),
    ]);

    const statuses = results
      .map((result) => result.httpStatus)
      .sort((left, right) => left - right);

    assert.deepEqual(
      statuses,
      [201, 409],
      JSON.stringify(results.map((result) => result.body)),
    );

    const departments = await prisma.department.findMany({
      where: {
        municipalityId: municipalityAId,
        name: {
          equals: "Secretaria Concorrente de Obras",
          mode: "insensitive",
        },
      },
      select: {
        id: true,
        name: true,
      },
    });

    assert.equal(departments.length, 1);
    assert.equal(departments[0].name, "Secretaria Concorrente de Obras");
  });

  it("trata renomeação concorrente de secretarias sem duplicar nomes", async () => {
    const [firstDepartment, secondDepartment] = await Promise.all([
      prisma.department.create({
        data: {
          name: "Secretaria Concorrente Um",
          municipalityId: municipalityAId,
        },
      }),
      prisma.department.create({
        data: {
          name: "Secretaria Concorrente Dois",
          municipalityId: municipalityAId,
        },
      }),
    ]);

    const results = await Promise.all([
      api(
        `/api/departments/${firstDepartment.id}`,
        jsonOptions("PATCH", managerAToken, {
          name: "Secretaria Municipal Concorrente",
        }),
      ),
      api(
        `/api/departments/${secondDepartment.id}`,
        jsonOptions("PATCH", managerAToken, {
          name: "SECRETARIA MUNICIPAL CONCORRENTE",
        }),
      ),
    ]);

    const statuses = results
      .map((result) => result.httpStatus)
      .sort((left, right) => left - right);

    assert.deepEqual(
      statuses,
      [200, 409],
      JSON.stringify(results.map((result) => result.body)),
    );

    const departments = await prisma.department.findMany({
      where: {
        id: {
          in: [firstDepartment.id, secondDepartment.id],
        },
      },
      select: {
        id: true,
        name: true,
      },
    });

    assert.equal(departments.length, 2);
    assert.equal(
      departments.filter(
        (department) => department.name === "Secretaria Municipal Concorrente",
      ).length,
      1,
    );

    assert.equal(
      departments.filter(
        (department) =>
          department.name === "Secretaria Concorrente Um" ||
          department.name === "Secretaria Concorrente Dois",
      ).length,
      1,
    );
  });

  it("permite o mesmo nome de categoria em secretarias diferentes e bloqueia duplicidade interna", async () => {
    const departmentNameA1 = "Secretaria de Categorias Dinâmicas A1";
    const departmentNameA2 = "Secretaria de Categorias Dinâmicas A2";
    const departmentNameB = "Secretaria de Categorias Dinâmicas B";

    const createdA1 = await api(
      "/api/departments",
      jsonOptions("POST", managerAToken, {
        name: departmentNameA1,
        categories: [
          {
            name: "Manutenção",
            description: "Manutenção de vias e equipamentos públicos",
          },
        ],
      }),
    );

    const createdA2 = await api(
      "/api/departments",
      jsonOptions("POST", managerAToken, {
        name: departmentNameA2,
        categories: [
          {
            name: "Manutenção",
            description: "Manutenção de quadras e equipamentos esportivos",
          },
        ],
      }),
    );

    const createdB = await api(
      "/api/departments",
      jsonOptions("POST", managerBToken, {
        name: departmentNameB,
        categories: [{ name: "Manutenção" }],
      }),
    );

    try {
      assert.equal(createdA1.httpStatus, 201, JSON.stringify(createdA1.body));
      assert.equal(createdA2.httpStatus, 201, JSON.stringify(createdA2.body));
      assert.equal(createdB.httpStatus, 201, JSON.stringify(createdB.body));
      assert.equal(createdA1.body.serviceCategories.length, 1);
      assert.equal(createdA2.body.serviceCategories.length, 1);
      assert.equal(createdB.body.serviceCategories.length, 1);

      assert.equal(
        new Set([
          createdA1.body.serviceCategories[0].id,
          createdA2.body.serviceCategories[0].id,
          createdB.body.serviceCategories[0].id,
        ]).size,
        3,
      );

      const duplicateInsideDepartment = await api(
        `/api/departments/${createdA1.body.id}`,
        jsonOptions("PATCH", managerAToken, {
          categories: [
            {
              id: createdA1.body.serviceCategories[0].id,
              name: "Manutenção",
            },
            {
              name: "  MANUTENÇÃO  ",
            },
          ],
        }),
      );

      assert.equal(
        duplicateInsideDepartment.httpStatus,
        400,
        JSON.stringify(duplicateInsideDepartment.body),
      );
      assert.match(
        duplicateInsideDepartment.body.message ?? "",
        /mais de uma vez/i,
      );

      const persistedCategories = await prisma.serviceCategory.findMany({
        where: {
          normalizedName: "manutencao",
        },
        select: {
          municipalityId: true,
          departmentId: true,
        },
      });

      assert.deepEqual(
        new Set(persistedCategories.map((category) => category.departmentId)),
        new Set([createdA1.body.id, createdA2.body.id, createdB.body.id]),
      );
    } finally {
      const departmentIds = [
        createdA1.body?.id,
        createdA2.body?.id,
        createdB.body?.id,
      ].filter((id): id is string => typeof id === "string");

      await prisma.serviceCategory.deleteMany({
        where: { departmentId: { in: departmentIds } },
      });
      await prisma.department.deleteMany({
        where: { id: { in: departmentIds } },
      });
    }
  });

  it("reserva Outros para a triagem manual e desfaz o cadastro da secretaria", async () => {
    const departmentName = "Secretaria com Categoria Reservada";
    const response = await api(
      "/api/departments",
      jsonOptions("POST", managerAToken, {
        name: departmentName,
        categories: [
          {
            name: "  OUTRÓS  ",
            description: "Esta categoria não deve ser persistida",
          },
        ],
      }),
    );

    assert.equal(response.httpStatus, 400, JSON.stringify(response.body));
    assert.match(response.body.message ?? "", /triagem manual/i);
    assert.equal(
      await prisma.department.count({
        where: {
          municipalityId: municipalityAId,
          name: departmentName,
        },
      }),
      0,
    );
    assert.equal(
      await prisma.serviceCategory.count({
        where: {
          municipalityId: municipalityAId,
          normalizedName: "outros",
        },
      }),
      0,
    );
  });

  it("lista somente categorias ativas do município e inclui Outros", async () => {
    const citizenToken = await login(citizen);
    const categoryA = await prisma.serviceCategory.create({
      data: {
        name: "Construção de Equipamentos Públicos",
        normalizedName: "construcao de equipamentos publicos",
        description: "Escolas, creches e postos de saúde",
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
      },
    });
    const categoryB = await prisma.serviceCategory.create({
      data: {
        name: "Categoria Exclusiva do Município B",
        normalizedName: "categoria exclusiva do municipio b",
        municipalityId: municipalityBId,
        departmentId: departmentBId,
      },
    });

    try {
      const response = await api(
        "/api/service-request-categories?city=Munic%C3%ADpio%20de%20Teste%20A&state=GO",
        { headers: authHeaders(citizenToken) },
      );

      assert.equal(response.httpStatus, 200, JSON.stringify(response.body));
      assert.equal(response.body.municipality.id, municipalityAId);
      assert.equal(
        response.body.categories.some(
          (category: { id: string | null }) => category.id === categoryA.id,
        ),
        true,
      );
      assert.equal(
        response.body.categories.some(
          (category: { id: string | null }) => category.id === categoryB.id,
        ),
        false,
      );

      const availableCategory = response.body.categories.find(
        (category: { id: string | null }) => category.id === categoryA.id,
      );
      const other = response.body.categories.find(
        (category: { id: string | null }) => category.id === null,
      );

      assert.ok(availableCategory);
      assert.equal(availableCategory.department.id, departmentA1Id);
      assert.equal(typeof availableCategory.department.name, "string");
      assert.ok(other);
      assert.equal(other.name, "Outros");
      assert.equal(other.routesAutomatically, false);
      assert.equal(other.department, null);
    } finally {
      await prisma.serviceCategory.deleteMany({
        where: { id: { in: [categoryA.id, categoryB.id] } },
      });
    }
  });

  it("encaminha automaticamente uma categoria dinâmica para a secretaria ativa", async () => {
    const citizenToken = await login(citizen);
    const category = await prisma.serviceCategory.create({
      data: {
        name: "Iluminação para Triagem Automática",
        normalizedName: "iluminacao para triagem automatica",
        municipalityId: municipalityAId,
        departmentId: departmentA1Id,
      },
    });
    const response = await api(
      "/api/service-requests",
      citizenRequestOptions(citizenToken, {
        categoryId: category.id,
        description: "Poste apagado para validar a triagem automática",
        filename: "triagem-automatica.png",
      }),
    );

    try {
      assert.equal(response.httpStatus, 201, JSON.stringify(response.body));
      assert.equal(response.body.categoryId, category.id);
      assert.equal(response.body.categoryName, category.name);
      assert.equal(
        response.body.status,
        ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      );

      const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
        where: { id: response.body.id },
        select: {
          status: true,
          municipalityId: true,
          departmentId: true,
          forwardedById: true,
          forwardedAt: true,
          histories: {
            select: {
              oldStatus: true,
              newStatus: true,
              changedById: true,
              note: true,
            },
          },
        },
      });

      assert.equal(persistedRequest.municipalityId, municipalityAId);
      assert.equal(persistedRequest.departmentId, departmentA1Id);
      assert.equal(
        persistedRequest.status,
        ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      );
      assert.equal(persistedRequest.forwardedById, null);
      assert.ok(persistedRequest.forwardedAt instanceof Date);
      assert.equal(persistedRequest.histories.length, 2);

      const receivedHistory = persistedRequest.histories.find(
        (history) =>
          history.oldStatus === null &&
          history.newStatus === ServiceRequestStatus.RECEIVED,
      );
      const automaticHistory = persistedRequest.histories.find(
        (history) =>
          history.oldStatus === ServiceRequestStatus.RECEIVED &&
          history.newStatus === ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      );

      assert.ok(receivedHistory);
      assert.equal(receivedHistory.changedById, citizen.id);
      assert.ok(automaticHistory);
      assert.equal(automaticHistory.changedById, null);
      assert.match(automaticHistory.note ?? "", /encaminhada automaticamente/i);
    } finally {
      await removeCitizenRequestUploads(response.body);
      await prisma.serviceCategory.delete({ where: { id: category.id } });
    }
  });

  it("mantém a escolha explícita de Outros na triagem manual sem categoria cadastrada", async () => {
    const citizenToken = await login(citizen);
    const response = await api(
      "/api/service-requests",
      citizenRequestOptions(citizenToken, {
        description: "Caso indefinido que precisa de revisão humana",
        filename: "triagem-manual-other.png",
      }),
    );

    try {
      assert.equal(response.httpStatus, 201, JSON.stringify(response.body));
      assert.equal(response.body.status, ServiceRequestStatus.RECEIVED);
      assert.equal(response.body.categoryId, null);
      assert.equal(response.body.categoryName, "Outros");

      const persistedRequest = await prisma.serviceRequest.findUniqueOrThrow({
        where: { id: response.body.id },
        select: {
          status: true,
          departmentId: true,
          forwardedAt: true,
          histories: { select: { id: true } },
        },
      });

      assert.equal(persistedRequest.status, ServiceRequestStatus.RECEIVED);
      assert.equal(persistedRequest.departmentId, null);
      assert.equal(persistedRequest.forwardedAt, null);
      assert.equal(persistedRequest.histories.length, 1);
    } finally {
      await removeCitizenRequestUploads(response.body);
    }
  });

  it("rejeita categoria pertencente a outro município", async () => {
    const citizenToken = await login(citizen);
    const category = await prisma.serviceCategory.create({
      data: {
        name: "Categoria Estrangeira para Triagem",
        normalizedName: "categoria estrangeira para triagem",
        municipalityId: municipalityBId,
        departmentId: departmentBId,
      },
    });
    const requestsBefore = await prisma.serviceRequest.count();
    const response = await api(
      "/api/service-requests",
      citizenRequestOptions(citizenToken, {
        categoryId: category.id,
        description: "Categoria que não pertence ao município informado",
        filename: "triagem-isolamento-municipal.png",
      }),
    );

    try {
      assert.equal(response.httpStatus, 400, JSON.stringify(response.body));
      assert.match(response.body.message ?? "", /não pertence ao município/i);
      assert.equal(await prisma.serviceRequest.count(), requestsBefore);
    } finally {
      await prisma.serviceCategory.delete({ where: { id: category.id } });
    }
  });

  it("rejeita categoria vinculada a uma secretaria inativa", async () => {
    const citizenToken = await login(citizen);
    const inactiveDepartment = await prisma.department.create({
      data: {
        municipalityId: municipalityAId,
        name: "Secretaria Inativa da Triagem Dinâmica",
        isActive: false,
      },
    });
    const category = await prisma.serviceCategory.create({
      data: {
        name: "Categoria da Secretaria Inativa",
        normalizedName: "categoria da secretaria inativa",
        municipalityId: municipalityAId,
        departmentId: inactiveDepartment.id,
      },
    });
    const response = await api(
      "/api/service-requests",
      citizenRequestOptions(citizenToken, {
        categoryId: category.id,
        description: "Solicitação com categoria temporariamente indisponível",
        filename: "triagem-secretaria-inativa.png",
      }),
    );

    try {
      assert.equal(response.httpStatus, 400, JSON.stringify(response.body));
      assert.match(response.body.message ?? "", /inativa/i);
    } finally {
      await prisma.serviceCategory.delete({ where: { id: category.id } });
      await prisma.department.delete({ where: { id: inactiveDepartment.id } });
    }
  });

  it("cria, rotaciona e encerra sessão móvel sem cookie ou origem", async () => {
    const session = await loginMobileWithSession(citizen);

    const refreshResponse = await fetch(`${baseUrl}/api/auth/mobile/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: session.refreshToken,
      }),
    });

    const refreshBody = await refreshResponse.json().catch(() => ({}));

    assert.equal(refreshResponse.status, 200, JSON.stringify(refreshBody));
    assert.equal(refreshResponse.headers.get("set-cookie"), null);
    assert.match(
      refreshResponse.headers.get("cache-control") ?? "",
      /no-store/i,
    );

    const rotatedAccessToken = refreshBody.accessToken ?? refreshBody.token;
    const rotatedRefreshToken = refreshBody.refreshToken;

    assert.equal(typeof rotatedAccessToken, "string");
    assert.equal(typeof rotatedRefreshToken, "string");
    assert.match(rotatedRefreshToken, /^[A-Fa-f0-9]{128}$/);
    assert.notEqual(rotatedRefreshToken, session.refreshToken);

    const meResult = await api("/api/me", {
      headers: authHeaders(rotatedAccessToken),
    });

    assert.equal(meResult.httpStatus, 200, JSON.stringify(meResult.body));
    assert.equal(meResult.body.user.id, citizen.id);

    const logoutResponse = await fetch(`${baseUrl}/api/auth/mobile/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: rotatedRefreshToken,
      }),
    });

    assert.equal(logoutResponse.status, 204);
    assert.equal(logoutResponse.headers.get("set-cookie"), null);
    assert.match(
      logoutResponse.headers.get("cache-control") ?? "",
      /no-store/i,
    );

    const refreshAfterLogout = await api("/api/auth/mobile/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: rotatedRefreshToken,
      }),
    });

    assert.equal(
      refreshAfterLogout.httpStatus,
      401,
      JSON.stringify(refreshAfterLogout.body),
    );
    assert.equal(
      refreshAfterLogout.body.message,
      "Sessão expirada. Faça login novamente.",
    );
  });

  it("rejeita payloads móveis inválidos sem erro interno", async () => {
    const malformedRefresh = await api("/api/auth/mobile/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: "token-invalido",
      }),
    });

    assert.equal(
      malformedRefresh.httpStatus,
      400,
      JSON.stringify(malformedRefresh.body),
    );

    const unexpectedField = await api("/api/auth/mobile/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: "a".repeat(128),
        unexpected: true,
      }),
    });

    assert.equal(
      unexpectedField.httpStatus,
      400,
      JSON.stringify(unexpectedField.body),
    );

    const malformedLogout = await api("/api/auth/mobile/logout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: "token-invalido",
      }),
    });

    assert.equal(
      malformedLogout.httpStatus,
      400,
      JSON.stringify(malformedLogout.body),
    );
  });

  it("consome refresh móvel atomicamente em requisições concorrentes", async () => {
    const session = await loginMobileWithSession(citizen);

    const refreshRequest = () =>
      fetch(`${baseUrl}/api/auth/mobile/refresh`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          refreshToken: session.refreshToken,
        }),
      });

    const responses = await Promise.all([refreshRequest(), refreshRequest()]);

    const statuses = responses
      .map((response) => response.status)
      .sort((left, right) => left - right);

    assert.deepEqual(statuses, [200, 401]);

    const successfulResponse = responses.find(
      (response) => response.status === 200,
    );

    assert.ok(successfulResponse);

    const successfulBody = await successfulResponse.json().catch(() => ({}));

    assert.match(successfulBody.refreshToken, /^[A-Fa-f0-9]{128}$/);

    const refreshAfterReplay = await api("/api/auth/mobile/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refreshToken: successfulBody.refreshToken,
      }),
    });

    assert.equal(
      refreshAfterReplay.httpStatus,
      401,
      JSON.stringify(refreshAfterReplay.body),
    );

    const activeRefreshTokens = await prisma.refreshToken.count({
      where: {
        userId: citizen.id,
        revokedAt: null,
      },
    });

    assert.equal(activeRefreshTokens, 0);
  });

  it("rejeita origens não confiáveis nas operações de sessão", async () => {
    const session = await loginWithSession(managerA);
    const trustedOrigin = new URL(env.WEB_URL).origin;
    const untrustedOrigin = "https://origem-maliciosa.test";

    const untrustedRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: session.refreshCookie,
        Origin: untrustedOrigin,
      },
    });

    assert.equal(untrustedRefresh.status, 403);

    const trustedRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: session.refreshCookie,
        Origin: trustedOrigin,
      },
    });

    assert.equal(trustedRefresh.status, 200);

    const setCookieHeader = trustedRefresh.headers.get("set-cookie");

    assert.ok(setCookieHeader);

    const rotatedRefreshCookie = setCookieHeader.split(";")[0];

    const untrustedLogout = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: rotatedRefreshCookie,
        Origin: untrustedOrigin,
      },
    });

    assert.equal(untrustedLogout.status, 403);

    const refreshAfterRejectedLogout = await fetch(
      `${baseUrl}/api/auth/refresh`,
      {
        method: "POST",
        headers: {
          Cookie: rotatedRefreshCookie,
          Origin: trustedOrigin,
        },
      },
    );

    assert.equal(
      refreshAfterRejectedLogout.status,
      200,
      JSON.stringify(await refreshAfterRejectedLogout.json().catch(() => ({}))),
    );
  });

  it("rejeita refresh cookie malformado sem erro interno", async () => {
    const trustedOrigin = new URL(env.WEB_URL).origin;

    const response = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: "urbanize_refresh_token=%E0%A4%A",
        Origin: trustedOrigin,
      },
    });

    const body = await response.json().catch(() => ({}));

    assert.equal(response.status, 401, JSON.stringify(body));

    const setCookieHeader = response.headers.get("set-cookie");

    assert.ok(setCookieHeader);
    assert.match(setCookieHeader, /^urbanize_refresh_token=;/);
  });

  it("consome o refresh token atomicamente em requisicoes concorrentes", async () => {
    const session = await loginWithSession(managerA);
    const trustedOrigin = new URL(env.WEB_URL).origin;

    const refreshRequest = () =>
      fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: {
          Cookie: session.refreshCookie,
          Origin: trustedOrigin,
        },
      });

    const responses = await Promise.all([refreshRequest(), refreshRequest()]);

    const statuses = responses
      .map((response) => response.status)
      .sort((left, right) => left - right);

    assert.deepEqual(statuses, [200, 401]);

    const successfulResponse = responses.find(
      (response) => response.status === 200,
    );

    assert.ok(successfulResponse);

    const setCookieHeader = successfulResponse.headers.get("set-cookie");

    assert.ok(setCookieHeader);

    const rotatedRefreshCookie = setCookieHeader.split(";")[0];

    assert.match(
      rotatedRefreshCookie,
      /^urbanize_refresh_token=[A-Fa-f0-9]{128}$/,
    );

    const refreshAfterReplay = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: rotatedRefreshCookie,
        Origin: trustedOrigin,
      },
    });

    assert.equal(refreshAfterReplay.status, 401);

    const activeRefreshTokens = await prisma.refreshToken.count({
      where: {
        userId: managerA.id,
        revokedAt: null,
      },
    });

    assert.equal(activeRefreshTokens, 0);
  });

  it("protege a configuracao e o parsing do refresh cookie", () => {
    const cookieSecurity =
      require("../src/config/refreshTokenCookie") as typeof import("../src/config/refreshTokenCookie");

    const validToken = "a".repeat(128);

    assert.equal(
      cookieSecurity.getRefreshTokenCookieName("test"),
      "urbanize_refresh_token",
    );
    assert.equal(
      cookieSecurity.getRefreshTokenCookieName("production"),
      "__Secure-urbanize_refresh_token",
    );

    assert.deepEqual(
      cookieSecurity.getRefreshTokenCookieOptions("production", 7),
      {
        httpOnly: true,
        secure: true,
        sameSite: "none",
        path: "/api/auth",
        maxAge: 7 * 24 * 60 * 60 * 1000,
      },
    );

    assert.equal(
      cookieSecurity.getRefreshTokenFromCookieHeader(
        "urbanize_refresh_token=" + validToken,
        "test",
      ),
      validToken,
    );
    assert.equal(
      cookieSecurity.getRefreshTokenFromCookieHeader(
        "urbanize_refresh_token=%E0%A4%A",
        "test",
      ),
      null,
    );
    assert.equal(
      cookieSecurity.getRefreshTokenFromCookieHeader(
        "urbanize_refresh_token=" +
          validToken +
          "; urbanize_refresh_token=" +
          validToken,
        "test",
      ),
      null,
    );
  });

  it("aplica politica segura de Swagger e valida o OpenAPI local", async () => {
    assert.equal(isSwaggerEnabled("development", undefined), true);
    assert.equal(isSwaggerEnabled("test", undefined), true);
    assert.equal(isSwaggerEnabled("production", undefined), false);
    assert.equal(isSwaggerEnabled("production", true), true);

    assert.equal(validateOpenApiSpec(swaggerSpec), true);
    assert.deepEqual(findOpenApiPathCollisions(), []);

    const document = swaggerSpec as {
      info: { description: string };
      paths: Record<string, Record<string, unknown>>;
      components: {
        schemas: Record<string, unknown>;
      };
    };
    const documentedPaths = [
      "/health",
      "/",
      "/admin",
      "/auth/register",
      "/auth/mobile/verify-email",
      "/auth/mobile/resend-verification-code",
      "/auth/login",
      "/auth/refresh",
      "/me",
      "/service-requests",
      "/service-requests/{id}/complete",
      "/uploads/{fileName}",
      "/uploads/service-request-completions/{fileName}",
      "/auth/logout",
      "/auth/mobile/login",
      "/auth/mobile/refresh",
      "/auth/mobile/logout",
      "/service-requests/my",
      "/service-requests/{id}",
      "/service-requests/{id}/history",
    ];

    for (const pathName of documentedPaths) {
      assert.ok(document.paths[pathName], `${pathName} ausente no OpenAPI`);
    }

    for (const schemaName of [
      "CitizenServiceRequestImage",
      "CitizenServiceRequest",
      "CitizenServiceRequestPage",
      "CitizenServiceRequestHistoryItem",
    ]) {
      assert.ok(
        document.components.schemas[schemaName],
        `${schemaName} ausente no OpenAPI`,
      );
    }

    assert.match(
      JSON.stringify(document.paths["/service-requests"].post),
      /CitizenServiceRequest/,
    );

    assert.doesNotMatch(document.info.description, /legad.*catalog/i);
    assert.ok(document.paths["/health"].get);
    assert.ok(document.paths["/"].get);
    assert.ok(document.paths["/admin"].get);
    assert.ok(document.paths["/auth/register"].post);
    assert.ok(document.paths["/auth/mobile/verify-email"].post);
    assert.ok(document.paths["/auth/mobile/resend-verification-code"].post);
    assert.match(
      JSON.stringify(document.paths["/auth/mobile/verify-email"].post),
      /ADDRESS_SETUP/,
    );

    assert.match(
      JSON.stringify(document.paths["/auth/register"].post),
      /expiresInSeconds/,
    );
    assert.match(
      JSON.stringify(document.paths["/auth/register"].post),
      /"required":\["name","email","password","cpf","birthDate"\]/,
    );
    assert.match(
      JSON.stringify(document.paths["/auth/register"].post),
      /18 anos/,
    );
    assert.ok(document.paths["/auth/login"].post);
    assert.ok(document.paths["/auth/refresh"].post);
    assert.ok(document.paths["/auth/logout"].post);
    assert.ok(document.paths["/auth/mobile/login"].post);
    assert.ok(document.paths["/auth/mobile/refresh"].post);
    assert.ok(document.paths["/auth/mobile/logout"].post);
    assert.ok(document.paths["/me"].get);
    assert.ok(document.paths["/me"].patch);
    assert.ok(document.paths["/service-requests"].get);
    assert.ok(document.paths["/service-requests"].post);
    assert.ok(
      (
        document.paths["/health"].servers as Array<{ url: string }> | undefined
      )?.some((server) => server.url === "http://localhost:3333"),
    );

    const serializedSpec = JSON.stringify(swaggerSpec);
    assert.doesNotMatch(serializedSpec, /admin123/i);
    assert.doesNotMatch(serializedSpec, /ci_only_secret/i);
    assert.doesNotMatch(serializedSpec, /urbanize_refresh_token=[a-f0-9]/i);

    const docs = await fetch(`${baseUrl}/api/docs/`);

    assert.equal(docs.status, 200);
    assert.match(docs.headers.get("content-type") ?? "", /html/i);
  });

  it("aplica a politica de senha por caracteres, blocklist e bytes", async () => {
    const passphrase = "frase longa e segura";
    const passphraseWithBlockedSubstring =
      "minha passwordpassword frase legitima";
    const unicodePassphrase = "frase segura com acao \u00e7\u00e3";
    const legacyPassword = "Legada@123";
    const blockedPassword = "Senha1234567890";
    const blockedCaseVariation = "PASSWORDPASSWORD";
    const blockedFullWidth =
      "\uff30\uff21\uff33\uff33\uff37\uff2f\uff32\uff24\uff30\uff21\uff33\uff33\uff37\uff2f\uff32\uff24";
    const oversizedPassword = "\u00e1".repeat(37);

    assert.equal(Array.from(oversizedPassword).length, 37);
    assert.equal(Buffer.byteLength(oversizedPassword, "utf8"), 74);
    assert.equal(
      passwordBlocklistSize,
      passwordBlocklistMetadata.totalEntryCount,
    );
    assert.ok(passwordBlocklistSize > 90000);
    assert.equal(passwordBlocklistMetadata.sourceEntryCount, 99839);
    assert.equal(
      passwordBlocklistMetadata.originalSha256,
      "c2e5696882c603b76bb67a47ee970897e5a76fc4c3f5547abe3d0ca340c576e0",
    );

    assert.equal(newPasswordSchema.safeParse(passphrase).success, true);
    assert.equal(
      newPasswordSchema.safeParse(passphraseWithBlockedSubstring).success,
      true,
    );
    assert.equal(newPasswordSchema.safeParse(unicodePassphrase).success, true);
    assert.equal(newPasswordSchema.parse(unicodePassphrase), unicodePassphrase);
    assert.equal(isPasswordInBlocklist("123456789012345"), true);
    assert.equal(isPasswordInBlocklist("qwerty123456789"), true);
    assert.equal(isPasswordInBlocklist("password1234567"), true);
    assert.equal(isPasswordInBlocklist("urbanizeadmin123"), true);
    assert.equal(isPasswordInBlocklist(blockedCaseVariation), true);
    assert.equal(
      normalizePasswordForBlocklist(blockedFullWidth),
      "passwordpassword",
    );
    assert.equal(isPasswordInBlocklist(blockedFullWidth), true);
    assert.equal(newPasswordSchema.safeParse(blockedPassword).success, false);
    assert.equal(
      newPasswordSchema.safeParse(blockedCaseVariation).success,
      false,
    );
    assert.equal(newPasswordSchema.safeParse(blockedFullWidth).success, false);
    assert.equal(newPasswordSchema.safeParse("12345678901234").success, false);
    assert.equal(newPasswordSchema.safeParse(oversizedPassword).success, false);

    assert.equal(passwordInputSchema.safeParse(legacyPassword).success, true);
    assert.equal(passwordInputSchema.safeParse(blockedPassword).success, true);
    assert.equal(
      passwordInputSchema.safeParse(oversizedPassword).success,
      false,
    );

    await assert.rejects(() => hashPassword(oversizedPassword), {
      name: "RangeError",
    });

    const passphraseHash = await hashPassword(passphrase);

    assert.equal(
      await comparePassword(oversizedPassword, passphraseHash),
      false,
    );
  });

  it("bloqueia senhas comuns apenas em operações que definem nova senha", async () => {
    const blockedPassword = "Senha1234567890";
    const validPassword = "passphrase urbana valida";

    const blockedRegistration = await api("/api/auth/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Cadastro Senha Bloqueada",
        email: "senha.bloqueada.cadastro@test.local",
        password: blockedPassword,
        cpf: cpfFixture("100000060"),
        birthDate: "2000-01-15",
      }),
    });

    assert.equal(blockedRegistration.httpStatus, 400);

    const passwordPolicyAdmin = await createUser(
      {
        name: "Administrador de Senhas",
        email: "admin.senhas@test.local",
        cpf: "10000000061",
        role: UserRole.ADMIN,
      },
      await hashPassword(validPassword),
      validPassword,
    );

    const adminSession = await loginWithSession(passwordPolicyAdmin);

    const blockedManagerCreation = await api(
      "/api/users/managers",
      jsonOptions("POST", adminSession.accessToken, {
        name: "Gestor Senha Bloqueada",
        email: "gestor.senha.bloqueada@test.local",
        password: blockedPassword,
        cpf: cpfFixture("100000062"),
        municipalityId: municipalityAId,
      }),
    );

    assert.equal(blockedManagerCreation.httpStatus, 400);

    const currentCitizenToken = await login(citizen);
    const blockedOwnChange = await api(
      "/api/me/password",
      jsonOptions("PATCH", currentCitizenToken, {
        currentPassword: citizen.password,
        newPassword: blockedPassword,
        confirmNewPassword: blockedPassword,
      }),
    );

    assert.equal(blockedOwnChange.httpStatus, 400);

    const resetTarget = await createUser(
      {
        name: "Alvo Reset Senha Bloqueada",
        email: "reset.senha.bloqueada@test.local",
        cpf: "10000000063",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      await hashPassword(validPassword),
      validPassword,
    );

    const blockedAdminReset = await api(
      `/api/users/${resetTarget.id}/password`,
      jsonOptions("PATCH", adminSession.accessToken, {
        newPassword: blockedPassword,
      }),
    );

    assert.equal(blockedAdminReset.httpStatus, 400);

    const legacyBlockedLoginUser = await createUser(
      {
        name: "Login Legado Senha Bloqueada",
        email: "login.legado.senha.bloqueada@test.local",
        cpf: "10000000064",
        role: UserRole.CITIZEN,
        municipalityId: municipalityAId,
      },
      await hashPassword(blockedPassword),
      blockedPassword,
    );

    const legacyBlockedSession = await loginWithSession(legacyBlockedLoginUser);
    const legacyBlockedProfile = await api("/api/me", {
      headers: authHeaders(legacyBlockedSession.accessToken),
    });

    assert.equal(
      legacyBlockedProfile.httpStatus,
      200,
      JSON.stringify(legacyBlockedProfile.body),
    );
  });

  it("normaliza e serializa identidades de e-mail no cadastro", async () => {
    const password = "frase longa para cadastro";
    const firstEmail = "cadastro.case@test.local";
    const concurrentEmail = "cadastro.concorrente@test.local";
    const verificationCode = "654321";

    const fixtureEmails = [firstEmail, concurrentEmail];

    const fixtureCpfs = [
      cpfFixture("100000038"),
      cpfFixture("100000039"),
      cpfFixture("100000040"),
      cpfFixture("100000041"),
    ];

    const register = (email: string, cpf: string) =>
      api("/api/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Usuário de Identidade",
          email,
          password,
          cpf,
          birthDate: "2000-01-15",
        }),
      });

    try {
      const firstRegistration = await register(
        "Cadastro.Case@Test.Local",
        cpfFixture("100000038"),
      );

      assert.equal(
        firstRegistration.httpStatus,
        201,
        JSON.stringify(firstRegistration.body),
      );

      assert.equal(firstRegistration.body.email, firstEmail);

      const normalizedPendingRegistration =
        await prisma.pendingCitizenRegistration.findUnique({
          where: {
            email: firstEmail,
          },
        });

      assert.ok(normalizedPendingRegistration);
      assert.equal(normalizedPendingRegistration.email, firstEmail);

      await prisma.pendingCitizenRegistration.update({
        where: {
          email: firstEmail,
        },
        data: {
          codeHash: hashEmailVerificationCode(firstEmail, verificationCode),
          attempts: 0,
          expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        },
      });

      const verificationResult = await api("/api/auth/mobile/verify-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "CADASTRO.CASE@TEST.LOCAL",
          code: verificationCode,
        }),
      });

      assert.equal(
        verificationResult.httpStatus,
        200,
        JSON.stringify(verificationResult.body),
      );

      const caseInsensitiveLogin = await api("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "CADASTRO.CASE@TEST.LOCAL",
          password,
        }),
      });

      assert.equal(
        caseInsensitiveLogin.httpStatus,
        200,
        JSON.stringify(caseInsensitiveLogin.body),
      );

      const duplicateRegistration = await register(firstEmail, cpfFixture("100000039"));

      assert.equal(
        duplicateRegistration.httpStatus,
        409,
        JSON.stringify(duplicateRegistration.body),
      );

      const concurrentResults = await Promise.all([
        register("Cadastro.Concorrente@Test.Local", cpfFixture("100000040")),
        register(concurrentEmail, cpfFixture("100000041")),
      ]);

      assert.deepEqual(
        concurrentResults
          .map((result) => result.httpStatus)
          .sort((left, right) => left - right),
        [201, 409],
        JSON.stringify(concurrentResults.map((result) => result.body)),
      );

      assert.equal(
        await prisma.pendingCitizenRegistration.count({
          where: {
            email: concurrentEmail,
          },
        }),
        1,
      );

      assert.equal(
        await prisma.user.count({
          where: {
            email: concurrentEmail,
          },
        }),
        0,
      );
    } finally {
      await prisma.pendingCitizenRegistration.deleteMany({
        where: {
          OR: [
            {
              email: {
                in: fixtureEmails,
              },
            },
            {
              cpf: {
                in: fixtureCpfs,
              },
            },
          ],
        },
      });

      const fixtureUsers = await prisma.user.findMany({
        where: {
          OR: [
            {
              email: {
                in: fixtureEmails,
              },
            },
            {
              cpf: {
                in: fixtureCpfs,
              },
            },
          ],
        },
        select: {
          id: true,
        },
      });

      if (fixtureUsers.length > 0) {
        const fixtureUserIds = fixtureUsers.map((user) => user.id);

        await prisma.refreshToken.deleteMany({
          where: {
            userId: {
              in: fixtureUserIds,
            },
          },
        });

        await prisma.user.deleteMany({
          where: {
            id: {
              in: fixtureUserIds,
            },
          },
        });
      }
    }
  });

  it("rejeita access tokens com algoritmo ou escopo JWT inesperados", async () => {
    const currentUser = await prisma.user.findUniqueOrThrow({
      where: {
        id: managerA.id,
      },
      select: {
        id: true,
        role: true,
        sessionVersion: true,
      },
    });

    const payload = {
      id: currentUser.id,
      role: currentUser.role,
      sessionVersion: currentUser.sessionVersion,
    };

    const unexpectedAlgorithmToken = jwt.sign(payload, env.JWT_SECRET, {
      algorithm: "HS512",
      expiresIn: "15m",
    });

    const unexpectedAlgorithmResult = await api("/api/me", {
      headers: authHeaders(unexpectedAlgorithmToken),
    });

    assert.equal(
      unexpectedAlgorithmResult.httpStatus,
      401,
      JSON.stringify(unexpectedAlgorithmResult.body),
    );

    const tokenWithoutExpectedScope = jwt.sign(payload, env.JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "15m",
    });

    const tokenWithoutExpectedScopeResult = await api("/api/me", {
      headers: authHeaders(tokenWithoutExpectedScope),
    });

    assert.equal(
      tokenWithoutExpectedScopeResult.httpStatus,
      401,
      JSON.stringify(tokenWithoutExpectedScopeResult.body),
    );
  });

  it("protege o acesso aos arquivos de imagem pelo escopo da solicitação", async () => {
    const citizenToken = await login(citizen);

    assert.equal(path.isAbsolute(mediaUploadsDirectory), true);
    assert.ok(completionUploadDirectory.startsWith(mediaUploadsDirectory));
    assert.throws(() =>
      resolveUploadedFilePath(
        "/uploads/service-request-completions/../private.png",
      ),
    );

    const suffix = `${Date.now()}-${scopedRequestA1Id}`;
    const requestFileName = `imagem-protegida-${suffix}.png`;
    const completionFileName = `conclusao-protegida-${suffix}.png`;
    const missingFileName = `imagem-ausente-${suffix}.png`;

    const requestImagePath = path.resolve(
      mediaUploadsDirectory,
      requestFileName,
    );
    const completionImagePath = path.resolve(
      completionUploadDirectory,
      completionFileName,
    );

    const requestImageUrl = buildServiceRequestImageUrl(requestFileName);
    const completionImageUrl = buildCompletionImageUrl(completionFileName);
    const missingImageUrl = buildServiceRequestImageUrl(missingFileName);

    let requestImageId: string | undefined;
    let missingImageId: string | undefined;
    let completionId: string | undefined;
    let executorAssignmentCreated = false;
    let mediaAdminId: string | undefined;

    await Promise.all([
      fs.mkdir(mediaUploadsDirectory, { recursive: true }),
      fs.mkdir(completionUploadDirectory, { recursive: true }),
    ]);

    await Promise.all([
      fs.writeFile(requestImagePath, validPng),
      fs.writeFile(completionImagePath, validPng),
    ]);

    try {
      const requestImage = await prisma.serviceRequestImage.create({
        data: {
          serviceRequestId: scopedRequestA1Id,
          imageUrl: requestImageUrl,
        },
      });

      requestImageId = requestImage.id;

      const mediaAdminPassword = "MediaAdmin@123";
      const mediaAdmin = await createUser(
        {
          name: "Administrador de Mídia",
          email: `admin.media.${Date.now()}@test.local`,
          cpf: `${Date.now()}`.slice(-11),
          role: UserRole.ADMIN,
        },
        await hashPassword(mediaAdminPassword),
        mediaAdminPassword,
      );
      mediaAdminId = mediaAdmin.id;
      const mediaAdminToken = await login(mediaAdmin);

      const existingExecutorAssignment =
        await prisma.serviceRequestExecutor.findUnique({
          where: {
            serviceRequestId_executorId: {
              serviceRequestId: scopedRequestA1Id,
              executorId: executorA1.id,
            },
          },
        });

      if (!existingExecutorAssignment) {
        await prisma.serviceRequestExecutor.create({
          data: {
            serviceRequestId: scopedRequestA1Id,
            executorId: executorA1.id,
            assignedById: departmentManagerA1.id,
          },
        });
        executorAssignmentCreated = true;
      }

      const missingImage = await prisma.serviceRequestImage.create({
        data: {
          serviceRequestId: scopedRequestA1Id,
          imageUrl: missingImageUrl,
        },
      });

      missingImageId = missingImage.id;

      const latestCompletion = await prisma.serviceRequestCompletion.findFirst({
        where: {
          serviceRequestId: scopedRequestA1Id,
        },
        orderBy: {
          attemptNumber: "desc",
        },
        select: {
          attemptNumber: true,
        },
      });

      const completion = await prisma.serviceRequestCompletion.create({
        data: {
          serviceRequestId: scopedRequestA1Id,
          attemptNumber: (latestCompletion?.attemptNumber ?? 0) + 1,
          executorId: executorA1.id,
          note: "Conclusão criada para testar acesso ao arquivo",
          images: {
            create: {
              imageUrl: completionImageUrl,
            },
          },
        },
        include: {
          images: true,
        },
      });

      completionId = completion.id;

      const unauthenticatedRequestImage = await fetch(
        `${baseUrl}${requestImageUrl}`,
      );

      assert.equal(unauthenticatedRequestImage.status, 401);

      const ownerRequestImage = await fetch(`${baseUrl}${requestImageUrl}`, {
        headers: authHeaders(citizenToken),
      });

      assert.equal(ownerRequestImage.status, 200);
      assert.equal(
        ownerRequestImage.headers.get("x-content-type-options"),
        "nosniff",
      );
      assert.match(
        ownerRequestImage.headers.get("content-type") ?? "",
        /^image\/png\b/i,
      );
      assert.deepEqual(
        Buffer.from(await ownerRequestImage.arrayBuffer()),
        validPng,
      );

      const municipalityManagerImage = await fetch(
        `${baseUrl}${requestImageUrl}`,
        {
          headers: authHeaders(managerAToken),
        },
      );

      assert.equal(municipalityManagerImage.status, 200);

      const adminImage = await fetch(`${baseUrl}${requestImageUrl}`, {
        headers: authHeaders(mediaAdminToken),
      });

      assert.equal(adminImage.status, 200);

      const departmentManagerImage = await fetch(
        `${baseUrl}${requestImageUrl}`,
        {
          headers: authHeaders(departmentManagerA1Token),
        },
      );

      assert.equal(departmentManagerImage.status, 200);

      const assignedExecutorImage = await fetch(
        `${baseUrl}${requestImageUrl}`,
        {
          headers: authHeaders(executorA1Token),
        },
      );

      assert.equal(assignedExecutorImage.status, 200);

      const crossMunicipalityImage = await fetch(
        `${baseUrl}${requestImageUrl}`,
        {
          headers: authHeaders(managerBToken),
        },
      );

      assert.equal(crossMunicipalityImage.status, 403);

      const crossDepartmentImage = await fetch(`${baseUrl}${requestImageUrl}`, {
        headers: authHeaders(departmentManagerA2Token),
      });

      assert.equal(crossDepartmentImage.status, 403);

      const authorizedCompletionImage = await fetch(
        `${baseUrl}${completionImageUrl}`,
        {
          headers: authHeaders(departmentManagerA1Token),
        },
      );

      assert.equal(authorizedCompletionImage.status, 200);
      assert.deepEqual(
        Buffer.from(await authorizedCompletionImage.arrayBuffer()),
        validPng,
      );

      const crossMunicipalityCompletionImage = await fetch(
        `${baseUrl}${completionImageUrl}`,
        {
          headers: authHeaders(managerBToken),
        },
      );

      assert.equal(crossMunicipalityCompletionImage.status, 403);

      const missingFileImage = await fetch(`${baseUrl}${missingImageUrl}`, {
        headers: authHeaders(citizenToken),
      });

      assert.equal(missingFileImage.status, 404);

      const originalDownload = imageStorage.download;

      imageStorage.download = async () => {
        throw new ImageStorageError(
          "download",
          "PROVIDER_UNAVAILABLE",
          "synthetic provider failure",
        );
      };

      try {
        const unavailableProviderImage = await fetch(
          `${baseUrl}${requestImageUrl}`,
          {
            headers: authHeaders(citizenToken),
          },
        );

        assert.equal(unavailableProviderImage.status, 503);
        assert.deepEqual(await unavailableProviderImage.json(), {
          success: false,
          message: "Erro interno do servidor",
        });
      } finally {
        imageStorage.download = originalDownload;
      }

      const malformedImageKey = await fetch(
        `${baseUrl}/uploads/..%5Cprivate.png`,
        {
          headers: authHeaders(citizenToken),
        },
      );

      assert.equal(malformedImageKey.status, 404);
    } finally {
      const cleanupTasks: Promise<unknown>[] = [
        fs.unlink(requestImagePath).catch(() => undefined),
        fs.unlink(completionImagePath).catch(() => undefined),
      ];

      if (completionId) {
        cleanupTasks.push(
          prisma.serviceRequestCompletion.deleteMany({
            where: {
              id: completionId,
            },
          }),
        );
      }

      if (requestImageId) {
        cleanupTasks.push(
          prisma.serviceRequestImage.deleteMany({
            where: {
              id: requestImageId,
            },
          }),
        );
      }

      if (executorAssignmentCreated) {
        cleanupTasks.push(
          prisma.serviceRequestExecutor.deleteMany({
            where: {
              serviceRequestId: scopedRequestA1Id,
              executorId: executorA1.id,
            },
          }),
        );
      }

      if (mediaAdminId) {
        cleanupTasks.push(
          prisma.user.deleteMany({
            where: {
              id: mediaAdminId,
            },
          }),
        );
      }

      if (missingImageId) {
        cleanupTasks.push(
          prisma.serviceRequestImage.deleteMany({
            where: {
              id: missingImageId,
            },
          }),
        );
      }

      await Promise.allSettled(cleanupTasks);
    }
  });

  it("rejeita CPF inválido nas três criações administrativas sem gravar usuários", async () => {
    const password = "frase administrativa segura";
    const admin = await createUser({
      name: "Administrador de Teste CPF",
      email: "admin.validacao.cpf@test.local",
      cpf: cpfFixture("100000065"),
      role: UserRole.ADMIN,
    }, await hashPassword(password), password);
    const adminSession = await loginWithSession(admin);
    const routes = [
      ["/api/users/managers", adminSession.accessToken, { municipalityId: municipalityAId }],
      [`/api/departments/${departmentA1Id}/managers`, managerAToken, {}],
      ["/api/users/executors", departmentManagerA1Token, {}],
    ] as const;

    for (const [index, [path, token, extra]] of routes.entries()) {
      const email = `cpf-invalido-${index}@test.local`;
      const result = await api(path, jsonOptions("POST", token, {
        name: "Usuário com CPF inválido",
        email,
        password,
        cpf: "52998224726",
        ...extra,
      }));
      assert.equal(result.httpStatus, 400, JSON.stringify(result.body));
      assert.ok(result.body.errors.some((issue: { field: string }) => issue.field === "cpf"));
      assert.equal(await prisma.user.count({ where: { email } }), 0);
    }
  });

  it("normaliza identidades nas criações administrativas", async () => {
    const password = "frase administrativa segura";
    const passwordHash = await hashPassword(password);

    const identityAdmin = await createUser(
      {
        name: "Administrador de Identidades",
        email: "admin.identidades@test.local",
        cpf: "10000000042",
        role: UserRole.ADMIN,
      },
      passwordHash,
      password,
    );

    const adminSession = await loginWithSession(identityAdmin);

    const managerCreation = await api(
      "/api/users/managers",
      jsonOptions("POST", adminSession.accessToken, {
        name: "Gestor com E-mail Normalizado",
        email: "Gestor.Normalizado@Test.Local",
        password,
        cpf: cpfFixture("100000043"),
        municipalityId: municipalityAId,
      }),
    );

    assert.equal(
      managerCreation.httpStatus,
      201,
      JSON.stringify(managerCreation.body),
    );
    assert.equal(managerCreation.body.email, "gestor.normalizado@test.local");

    const duplicateManager = await api(
      "/api/users/managers",
      jsonOptions("POST", adminSession.accessToken, {
        name: "Gestor Duplicado",
        email: "gestor.normalizado@test.local",
        password,
        cpf: cpfFixture("100000044"),
        municipalityId: municipalityAId,
      }),
    );

    assert.equal(
      duplicateManager.httpStatus,
      409,
      JSON.stringify(duplicateManager.body),
    );

    const departmentManagerCreation = await api(
      `/api/departments/${departmentA1Id}/managers`,
      jsonOptions("POST", managerAToken, {
        name: "Responsável com E-mail Normalizado",
        email: "Responsavel.Normalizado@Test.Local",
        password,
        cpf: cpfFixture("100000045"),
      }),
    );

    assert.equal(
      departmentManagerCreation.httpStatus,
      201,
      JSON.stringify(departmentManagerCreation.body),
    );
    assert.equal(
      departmentManagerCreation.body.email,
      "responsavel.normalizado@test.local",
    );

    const executorCreation = await api(
      "/api/users/executors",
      jsonOptions("POST", departmentManagerA1Token, {
        name: "Executor com E-mail Normalizado",
        email: "Executor.Normalizado@Test.Local",
        password,
        cpf: cpfFixture("100000046"),
      }),
    );

    assert.equal(
      executorCreation.httpStatus,
      201,
      JSON.stringify(executorCreation.body),
    );
    assert.equal(
      executorCreation.body.email,
      "executor.normalizado@test.local",
    );
  });

  it("impede alterar e-mail pela atualização genérica do perfil", async () => {
    const password = "PerfilEmailBloqueado@123";

    const user = await createUser(
      {
        name: "Cidadão com E-mail Protegido",
        email: "perfil.protegido@test.local",
        cpf: "10000000047",
        role: UserRole.CITIZEN,
      },
      await hashPassword(password),
      password,
    );

    const session = await loginWithSession(user);

    const allowedUpdate = await api(
      "/api/me",
      jsonOptions("PATCH", session.accessToken, {
        name: "Perfil Atualizado com Segurança",
        phone: "62999999999",
      }),
    );

    assert.equal(
      allowedUpdate.httpStatus,
      200,
      JSON.stringify(allowedUpdate.body),
    );
    assert.equal(
      allowedUpdate.body.user.name,
      "Perfil Atualizado com Segurança",
    );
    assert.equal(allowedUpdate.body.user.phone, "62999999999");

    const blockedEmailUpdate = await api(
      "/api/me",
      jsonOptions("PATCH", session.accessToken, {
        name: "Alteração Não Deve Persistir",
        email: "novo.email@test.local",
      }),
    );

    assert.equal(
      blockedEmailUpdate.httpStatus,
      400,
      JSON.stringify(blockedEmailUpdate.body),
    );

    const persistedUser = await prisma.user.findUniqueOrThrow({
      where: {
        id: user.id,
      },
      select: {
        name: true,
        email: true,
        phone: true,
        sessionVersion: true,
      },
    });

    assert.equal(persistedUser.name, "Perfil Atualizado com Segurança");
    assert.equal(persistedUser.email, "perfil.protegido@test.local");
    assert.equal(persistedUser.phone, "62999999999");
    assert.equal(persistedUser.sessionVersion, 0);

    const activeSessionResult = await api("/api/me", {
      headers: authHeaders(session.accessToken),
    });

    assert.equal(
      activeSessionResult.httpStatus,
      200,
      JSON.stringify(activeSessionResult.body),
    );

    assert.equal(
      await prisma.refreshToken.count({
        where: {
          userId: user.id,
          revokedAt: null,
        },
      }),
      1,
    );
  });

  it("impede e-mail não normalizado diretamente no banco", async () => {
    const passwordHash = await hashPassword("BancoNormalizado@123");

    await assert.rejects(
      prisma.user.create({
        data: {
          name: "Usuário com E-mail Não Normalizado",
          email: "Email.Direto@Test.Local",
          password: passwordHash,
          cpf: "10000000049",
          role: UserRole.CITIZEN,
          isActive: true,
        },
      }),
    );

    assert.equal(
      await prisma.user.count({
        where: {
          email: {
            equals: "email.direto@test.local",
            mode: "insensitive",
          },
        },
      }),
      0,
    );
  });

  it("rejeita criação de solicitação com imagem acima do limite de pixels", async () => {
    const citizenToken = await login(citizen);
    const rootFilesBefore = new Set(await listRootUploadFiles());
    const temporaryFilesBefore = new Set(await listTemporaryUploadFiles());
    const requestCountBefore = await prisma.serviceRequest.count();
    const imageCountBefore = await prisma.serviceRequestImage.count();

    const result = await api(
      "/api/service-requests",
      citizenRequestOptions(citizenToken, {
        description: "Solicitação com imagem sintética acima do limite",
        filename: "criacao-pixels.png",
        images: [
          {
            content: pngWithDeclaredDimensions(5001, 5000),
            filename: "criacao-pixels.png",
            mimeType: "image/png",
          },
        ],
      }),
    );

    assert.equal(result.httpStatus, 400, JSON.stringify(result.body));
    assert.equal(result.body.message, "Imagem invalida");
    assert.equal(await prisma.serviceRequest.count(), requestCountBefore);
    assert.equal(await prisma.serviceRequestImage.count(), imageCountBefore);
    assert.equal(
      countFilesOutsideBaseline(await listRootUploadFiles(), rootFilesBefore),
      0,
      "imagem acima do limite não deve deixar arquivo final",
    );
    assert.equal(
      countFilesOutsideBaseline(
        await listTemporaryUploadFiles(),
        temporaryFilesBefore,
      ),
      0,
      "imagem acima do limite não deve deixar arquivo temporário",
    );
  });

  it("remove arquivos finais da criação quando a persistência falha após a sanitização", async (context) => {
    const citizenToken = await login(citizen);
    const rootFilesBefore = new Set(await listRootUploadFiles());
    const temporaryFilesBefore = new Set(await listTemporaryUploadFiles());
    const sentinelFileName = `sentinel-request-${randomUUID()}.png`;
    const sentinelPath = path.join(mediaUploadsDirectory, sentinelFileName);

    await fs.writeFile(sentinelPath, validPng);

    const rootFilesBeforeWithSentinel = new Set(
      await listRootUploadFiles(),
    );

    context.after(async () => {
      await fs.unlink(sentinelPath).catch(() => undefined);
    });

    const requestCountBefore = await prisma.serviceRequest.count();
    const imageCountBefore = await prisma.serviceRequestImage.count();

    const result = await withPrismaTransactionFailure(
      async () => {
        const currentFiles = await listRootUploadFiles();

        assert.equal(
          countFilesOutsideBaseline(
            currentFiles,
            rootFilesBeforeWithSentinel,
          ),
          2,
          "a sanitização deve gravar os arquivos finais antes da falha de persistência",
        );
        assert.equal(
          countFilesOutsideBaseline(
            await listTemporaryUploadFiles(),
            temporaryFilesBefore,
          ),
          0,
          "arquivos temporários não devem sobreviver até a persistência",
        );
      },
      () =>
        api(
          "/api/service-requests",
          citizenRequestOptions(citizenToken, {
            description: "Solicitação com falha sintética de persistência",
            filename: "persistencia-criacao.png",
            images: [
              {
                filename: "persistencia-criacao-a.png",
                mimeType: "image/png",
              },
              {
                filename: "persistencia-criacao-b.png",
                mimeType: "image/png",
              },
            ],
          }),
        ),
    );

    assert.equal(result.httpStatus, 500, JSON.stringify(result.body));
    assert.equal(result.body.message, "Erro interno do servidor");
    assert.equal(await prisma.serviceRequest.count(), requestCountBefore);
    assert.equal(await prisma.serviceRequestImage.count(), imageCountBefore);
    await fs.access(sentinelPath);
    assert.equal(
      countFilesOutsideBaseline(
        await listRootUploadFiles(),
        rootFilesBeforeWithSentinel,
      ),
      0,
      "a falha de persistência não deve deixar arquivos finais órfãos",
    );
    assert.equal(
      countFilesOutsideBaseline(
        await listTemporaryUploadFiles(),
        temporaryFilesBefore,
      ),
      0,
      "a falha de persistência não deve deixar arquivos temporários",
    );
  });

  it("retorna somente DTO público ao criar solicitação cidadã", async () => {
    const citizenToken = await login(citizen);
    const formData = new FormData();
    formData.append("categoryId", "OTHER");

    formData.append(
      "description",
      "Solicitação criada para validar o DTO público",
    );
    formData.append("latitude", "-16.6869");
    formData.append("longitude", "-49.2648");
    formData.append("street", "Rua do DTO Público");
    formData.append("district", "Centro");
    formData.append("city", "Município de Teste A");
    formData.append("state", "GO");
    formData.append("zipCode", "74000000");

    const contentArrayBuffer = validPng.buffer.slice(
      validPng.byteOffset,
      validPng.byteOffset + validPng.byteLength,
    ) as ArrayBuffer;

    formData.append(
      "images",
      new Blob([contentArrayBuffer], {
        type: "image/png",
      }),
      "dto-publico.png",
    );

    const response = await fetch(`${baseUrl}/api/service-requests`, {
      method: "POST",
      headers: authHeaders(citizenToken),
      body: formData,
    });

    const body = await response.json().catch(() => ({}));

    const uploadedFilePaths = Array.isArray(body.images)
      ? body.images.map((image: { imageUrl: string }) =>
          resolveUploadedFilePath(image.imageUrl),
        )
      : [];

    try {
      assert.equal(response.status, 201, JSON.stringify(body));

      assert.deepEqual(Object.keys(body).sort(), [
        "categoryId",
        "categoryName",
        "city",
        "complement",
        "createdAt",
        "description",
        "district",
        "id",
        "images",
        "latitude",
        "longitude",
        "municipalityRegion",
        "state",
        "status",
        "street",
        "updatedAt",
        "zipCode",
      ]);

      assert.equal(body.status, ServiceRequestStatus.RECEIVED);
      assert.equal(body.categoryId, null);
      assert.equal(body.categoryName, "Outros");
      assert.equal(body.municipalityRegion, null);
      assert.equal(body.images.length, 1);
      assert.match(
        body.images[0].imageUrl,
        /^\/uploads\/[a-zA-Z0-9_-]+\.png$/,
      );

      assert.deepEqual(Object.keys(body.images[0]).sort(), [
        "createdAt",
        "id",
        "imageUrl",
      ]);

      assert.equal(
        Object.prototype.hasOwnProperty.call(body, "municipalityId"),
        false,
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(body, "citizenId"),
        false,
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(body, "priority"),
        false,
      );
    } finally {
      await Promise.all(
        uploadedFilePaths.map((filePath: string) =>
          fs.rm(filePath, { force: true }),
        ),
      );
    }
  });

  it("isola histórico e imagens sem expor dados internos", async () => {
    const citizenToken = await login(citizen);

    const workflowRequest = await prisma.serviceRequest.findUniqueOrThrow({
      where: {
        id: workflowRequestId,
      },
      select: {
        status: true,
      },
    });

    const internalHistory = await prisma.serviceRequestHistory.create({
      data: {
        serviceRequestId: workflowRequestId,
        oldStatus: workflowRequest.status,
        newStatus: workflowRequest.status,
        changedById: managerA.id,
        note: "Evento interno criado para testar a privacidade do histórico",
      },
    });

    const citizenRequestPublicKeys = [
      "categoryId",
      "categoryName",
      "city",
      "complement",
      "createdAt",
      "description",
      "district",
      "id",
      "images",
      "latitude",
      "longitude",
      "municipalityRegion",
      "state",
      "status",
      "street",
      "updatedAt",
      "zipCode",
    ].sort();

    function assertCitizenRequestPublicShape(serviceRequest: any) {
      assert.ok(serviceRequest);

      assert.deepEqual(
        Object.keys(serviceRequest).sort(),
        citizenRequestPublicKeys,
      );

      if (serviceRequest.municipalityRegion !== null) {
        assert.equal(
          typeof serviceRequest.municipalityRegion,
          "object",
        );

        assert.deepEqual(
          Object.keys(serviceRequest.municipalityRegion).sort(),
          ["id", "name"],
        );

        assert.equal(
          typeof serviceRequest.municipalityRegion.id,
          "string",
        );

        assert.equal(
          typeof serviceRequest.municipalityRegion.name,
          "string",
        );
      }

      assert.ok(Array.isArray(serviceRequest.images));

      for (const image of serviceRequest.images) {
        assert.deepEqual(Object.keys(image).sort(), [
          "createdAt",
          "id",
          "imageUrl",
        ]);
      }
    }

    const citizenList = await api("/api/service-requests/my?page=1&limit=100", {
      headers: authHeaders(citizenToken),
    });

    assert.equal(citizenList.httpStatus, 200, JSON.stringify(citizenList.body));
    assert.ok(Array.isArray(citizenList.body.data));

    const listedWorkflowRequest = citizenList.body.data.find(
      (serviceRequest: any) => serviceRequest.id === workflowRequestId,
    );

    assertCitizenRequestPublicShape(listedWorkflowRequest);

    const citizenDetail = await api(
      `/api/service-requests/${workflowRequestId}`,
      {
        headers: authHeaders(citizenToken),
      },
    );

    assert.equal(
      citizenDetail.httpStatus,
      200,
      JSON.stringify(citizenDetail.body),
    );

    assertCitizenRequestPublicShape(citizenDetail.body);

    const citizenHistory = await api(
      `/api/service-requests/${workflowRequestId}/history`,
      {
        headers: authHeaders(citizenToken),
      },
    );

    assert.equal(
      citizenHistory.httpStatus,
      200,
      JSON.stringify(citizenHistory.body),
    );
    assert.ok(Array.isArray(citizenHistory.body));
    assert.ok(citizenHistory.body.length > 0);

    for (const history of citizenHistory.body) {
      assert.deepEqual(Object.keys(history).sort(), [
        "createdAt",
        "description",
        "id",
        "newStatus",
        "oldStatus",
      ]);

      assert.equal(
        Object.prototype.hasOwnProperty.call(history, "note"),
        false,
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(history, "changedBy"),
        false,
      );
    }

    const sanitizedInternalHistory = citizenHistory.body.find(
      (history: any) => history.id === internalHistory.id,
    );

    assert.ok(sanitizedInternalHistory);
    assert.equal(
      sanitizedInternalHistory.description,
      "Solicitação atualizada",
    );
    assert.doesNotMatch(
      JSON.stringify(sanitizedInternalHistory),
      /Evento interno criado/i,
    );

    const operationalHistory = await api(
      `/api/service-requests/${workflowRequestId}/history`,
      {
        headers: authHeaders(managerAToken),
      },
    );

    assert.equal(
      operationalHistory.httpStatus,
      200,
      JSON.stringify(operationalHistory.body),
    );

    const operationalInternalHistory = operationalHistory.body.find(
      (history: any) => history.id === internalHistory.id,
    );

    assert.ok(operationalInternalHistory);
    assert.equal(
      operationalInternalHistory.note,
      "Evento interno criado para testar a privacidade do histórico",
    );
    assert.equal(operationalInternalHistory.changedBy.id, managerA.id);
    assert.equal(operationalInternalHistory.changedBy.email, managerA.email);

    const crossMunicipalityHistory = await api(
      `/api/service-requests/${workflowRequestId}/history`,
      {
        headers: authHeaders(managerBToken),
      },
    );

    assert.equal(
      crossMunicipalityHistory.httpStatus,
      403,
      JSON.stringify(crossMunicipalityHistory.body),
    );

    const crossDepartmentHistory = await api(
      `/api/service-requests/${workflowRequestId}/history`,
      {
        headers: authHeaders(departmentManagerA2Token),
      },
    );

    assert.equal(
      crossDepartmentHistory.httpStatus,
      403,
      JSON.stringify(crossDepartmentHistory.body),
    );

    const requestB = await prisma.serviceRequest.create({
      data: {
        description: "Solicitação para testar isolamento de imagens",
        latitude: -23.5505,
        longitude: -46.6333,
        street: "Rua de Teste B",
        district: "Centro B",
        city: "municipio de teste b",
        state: "SP",
        citizenId: citizen.id,
        municipalityId: municipalityBId,
        departmentId: departmentBId,
        status: ServiceRequestStatus.FORWARDED_TO_DEPARTMENT,
      },
    });

    const [imageA, imageB, imageForDeletion] = await Promise.all([
      prisma.serviceRequestImage.create({
        data: {
          serviceRequestId: scopedRequestA1Id,
          imageUrl: `/uploads/teste-escopo-a-${Date.now()}.png`,
        },
      }),
      prisma.serviceRequestImage.create({
        data: {
          serviceRequestId: requestB.id,
          imageUrl: `/uploads/teste-escopo-b-${Date.now()}.png`,
        },
      }),
      prisma.serviceRequestImage.create({
        data: {
          serviceRequestId: scopedRequestA1Id,
          imageUrl: `/uploads/teste-exclusao-${Date.now()}.png`,
        },
      }),
    ]);

    const imagesFromA = await api("/api/service-requests/images", {
      headers: authHeaders(managerAToken),
    });

    assert.equal(imagesFromA.httpStatus, 200, JSON.stringify(imagesFromA.body));
    assert.ok(
      imagesFromA.body.some((image: { id: string }) => image.id === imageA.id),
    );
    assert.ok(
      !imagesFromA.body.some((image: { id: string }) => image.id === imageB.id),
    );

    const imagesFromB = await api("/api/service-requests/images", {
      headers: authHeaders(managerBToken),
    });

    assert.equal(imagesFromB.httpStatus, 200, JSON.stringify(imagesFromB.body));
    assert.ok(
      imagesFromB.body.some((image: { id: string }) => image.id === imageB.id),
    );
    assert.ok(
      !imagesFromB.body.some((image: { id: string }) => image.id === imageA.id),
    );

    const crossMunicipalityDeletion = await api(
      `/api/service-requests/${requestB.id}/image/${imageB.id}`,
      jsonOptions("DELETE", managerAToken),
    );

    assert.equal(
      crossMunicipalityDeletion.httpStatus,
      404,
      JSON.stringify(crossMunicipalityDeletion.body),
    );

    const mismatchedRequestDeletion = await api(
      `/api/service-requests/${scopedRequestA1Id}/image/${imageB.id}`,
      jsonOptions("DELETE", managerBToken),
    );

    assert.equal(
      mismatchedRequestDeletion.httpStatus,
      404,
      JSON.stringify(mismatchedRequestDeletion.body),
    );

    assert.equal(
      await prisma.serviceRequestImage.count({
        where: { id: imageB.id },
      }),
      1,
    );

    const authorizedDeletion = await api(
      `/api/service-requests/${scopedRequestA1Id}/image/${imageForDeletion.id}`,
      jsonOptions("DELETE", managerAToken),
    );

    assert.equal(
      authorizedDeletion.httpStatus,
      200,
      JSON.stringify(authorizedDeletion.body),
    );

    const storageFailureFileName = `teste-falha-storage-${Date.now()}.png`;
    const storageFailurePath = path.join(
      mediaUploadsDirectory,
      storageFailureFileName,
    );
    const storageFailureImage = await prisma.serviceRequestImage.create({
      data: {
        serviceRequestId: scopedRequestA1Id,
        imageUrl: buildServiceRequestImageUrl(storageFailureFileName),
      },
    });
    const originalDelete = imageStorage.delete;
    const originalConsoleError = console.error;

    await fs.writeFile(storageFailurePath, validPng);
    imageStorage.delete = async () => {
      throw new ImageStorageError(
        "delete",
        "PROVIDER_UNAVAILABLE",
        "synthetic provider failure",
      );
    };
    console.error = () => undefined;

    try {
      const deletionWithStorageFailure = await api(
        `/api/service-requests/${scopedRequestA1Id}/image/${storageFailureImage.id}`,
        jsonOptions("DELETE", managerAToken),
      );

      assert.equal(
        deletionWithStorageFailure.httpStatus,
        200,
        JSON.stringify(deletionWithStorageFailure.body),
      );
      assert.equal(
        await prisma.serviceRequestImage.count({
          where: { id: storageFailureImage.id },
        }),
        0,
      );
      await fs.access(storageFailurePath);
    } finally {
      imageStorage.delete = originalDelete;
      console.error = originalConsoleError;
      await fs.unlink(storageFailurePath).catch(() => undefined);
      await prisma.serviceRequestImage.deleteMany({
        where: { id: storageFailureImage.id },
      });
    }

    const repeatedDeletion = await api(
      `/api/service-requests/${scopedRequestA1Id}/image/${imageForDeletion.id}`,
      jsonOptions("DELETE", managerAToken),
    );

    assert.equal(
      repeatedDeletion.httpStatus,
      404,
      JSON.stringify(repeatedDeletion.body),
    );
  });
});
