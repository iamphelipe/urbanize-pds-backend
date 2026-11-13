import assert from "node:assert/strict";
import fs from "node:fs/promises";
import sharp from "sharp";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  after,
  before,
  describe,
  it,
} from "node:test";

import {
  MunicipalityRegionType,
  UserRole,
} from "@prisma/client";

import { app } from "../src/app";
import {
  resolveUploadedFilePath,
  uploadsDirectory,
} from "../src/config/mediaStorage";
import { prisma } from "../src/lib/prisma";
import { hashPassword } from "../src/utils/hash";
import {
  createServiceRequest,
  createServiceRequestWithMetadata,
  findServiceRequestById,
  listExecutorServiceRequests,
  listMyServiceRequests,
  listServiceRequestsMap,
  listServiceRequestsService,
} from "../src/services/serviceRequestService";

interface ApiResult {
  httpStatus: number;
  body: any;
}

interface Credentials {
  email: string;
  password: string;
}

let server: Server | undefined;
let baseUrl = "";

let municipalityAId = "";
let municipalityBId = "";

let managerAToken = "";
let managerBToken = "";

let cangasId = "";
let morroId = "";
let citizenId = "";
let citizenToken = "";
let managerAId = "";
let executorId = "";

async function api(
  path: string,
  options: RequestInit = {},
): Promise<ApiResult> {
  const response = await fetch(`${baseUrl}${path}`, options);

  const body = await response
    .json()
    .catch(() => ({}));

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
  method: "POST" | "PUT",
  token: string,
  body: unknown,
): RequestInit {
  return {
    method,
    headers: {
      ...authHeaders(token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  };
}

async function serviceRequestMultipartOptions(
  token: string,
  clientRequestId: string,
  fileName: string,
) {
  const imageBuffer = await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 3,
      background: {
        r: 255,
        g: 255,
        b: 255,
      },
    },
  })
    .png()
    .toBuffer();

  const formData = new FormData();
  formData.append("categoryId", "OTHER");

  formData.append(
    "description",
    "Solicitacao HTTP idempotente para teste offline",
  );
  formData.append("clientRequestId", clientRequestId);
  formData.append("latitude", "-11.0");
  formData.append("longitude", "-48.0");
  formData.append("street", "Rua HTTP Idempotencia");
  formData.append("district", "Centro");
  formData.append(
    "city",
    "Santa Rosa do Tocantins",
  );
  formData.append("state", "TO");
  formData.append("zipCode", "77375000");
  formData.append(
    "images",
    new Blob([new Uint8Array(imageBuffer)], {
      type: "image/png",
    }),
    fileName,
  );

  return {
    method: "POST",
    headers: authHeaders(token),
    body: formData,
  } satisfies RequestInit;
}

async function listRootUploadFiles() {
  const entries = await fs.readdir(
    uploadsDirectory,
    { withFileTypes: true },
  );

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

async function login(
  credentials: Credentials,
) {
  const result = await api(
    "/api/auth/login",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(credentials),
    },
  );

  assert.equal(
    result.httpStatus,
    200,
    JSON.stringify(result.body),
  );

  const token =
    result.body.accessToken ??
    result.body.token;

  assert.equal(typeof token, "string");

  return token as string;
}

before(async () => {
  server = await new Promise<Server>(
    (resolve, reject) => {
      const candidate = app.listen(
        0,
        "127.0.0.1",
        () => {
          resolve(candidate);
        },
      );

      candidate.once("error", reject);
    },
  );

  const address = server.address();

  assert.ok(
    address &&
      typeof address !== "string",
  );

  baseUrl =
    `http://127.0.0.1:${
      (address as AddressInfo).port
    }`;

  const municipalityA =
    await prisma.municipality.create({
      data: {
        name: "Santa Rosa do Tocantins",
        state: "TO",
      },
    });

  const municipalityB =
    await prisma.municipality.create({
      data: {
        name: "Município Vizinho de Teste",
        state: "TO",
      },
    });

  municipalityAId = municipalityA.id;
  municipalityBId = municipalityB.id;

  const password = "DistritoTeste@123";
  const passwordHash =
    await hashPassword(password);

  const managerA =
    await prisma.user.create({
      data: {
        name: "Gestor Santa Rosa",
        email:
          "gestor.santa.rosa@test.local",
        cpf: "91000000001",
        password: passwordHash,
        role: UserRole.MANAGER,
        municipalityId:
          municipalityAId,
        isActive: true,
      },
      select: {
        id: true,
        email: true,
      },
    });

  managerAId = managerA.id;

  const managerB =
    await prisma.user.create({
      data: {
        name: "Gestor Município B",
        email:
          "gestor.municipio.b@test.local",
        cpf: "91000000002",
        password: passwordHash,
        role: UserRole.MANAGER,
        municipalityId:
          municipalityBId,
        isActive: true,
      },
      select: {
        email: true,
      },
    });

  managerAToken = await login({
    email: managerA.email,
    password,
  });

  managerBToken = await login({
    email: managerB.email,
    password,
  });

  const citizen =
    await prisma.user.create({
      data: {
        name: "Cidadao Distritos",
        email:
          "cidadao.distritos@test.local",
        cpf: "91000000003",
        password: passwordHash,
        role: UserRole.CITIZEN,
        isActive: true,
        emailVerifiedAt: new Date(),
      },
      select: {
        id: true,
        email: true,
      },
    });

  citizenId = citizen.id;

  citizenToken = await login({
    email: citizen.email,
    password,
  });

  const executor =
    await prisma.user.create({
      data: {
        name: "Executor Distritos",
        email:
          "executor.distritos@test.local",
        cpf: "91000000004",
        password: passwordHash,
        role: UserRole.EXECUTOR,
        municipalityId:
          municipalityAId,
        isActive: true,
      },
      select: {
        id: true,
      },
    });

  executorId = executor.id;
});

after(async () => {
  if (server) {
    await new Promise<void>(
      (resolve, reject) => {
        server?.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      },
    );
  }

  await prisma.$disconnect();
});

describe(
  "distritos municipais",
  { concurrency: false },
  () => {
    it(
      "permite ao gestor criar Cangas como DISTRICT",
      async () => {
        const result = await api(
          "/api/municipality-regions",
          jsonOptions(
            "POST",
            managerAToken,
            {
              name: "Cangas",
            },
          ),
        );

        assert.equal(
          result.httpStatus,
          201,
          JSON.stringify(result.body),
        );

        assert.equal(
          result.body.name,
          "Cangas",
        );

        assert.equal(
          result.body.type,
          MunicipalityRegionType.DISTRICT,
        );

        assert.equal(
          result.body.municipalityId,
          municipalityAId,
        );

        assert.equal(
          result.body.isActive,
          true,
        );

        cangasId = result.body.id;

        const persisted =
          await prisma.municipalityRegion
            .findUniqueOrThrow({
              where: {
                id: cangasId,
              },
            });

        assert.equal(
          persisted.normalizedName,
          "cangas",
        );

        assert.equal(
          persisted.type,
          MunicipalityRegionType.DISTRICT,
        );
      },
    );

    it(
      "normaliza Morro de São João e cria somente como DISTRICT",
      async () => {
        const result = await api(
          "/api/municipality-regions",
          jsonOptions(
            "POST",
            managerAToken,
            {
              name: "  morro   de são joão  ",
            },
          ),
        );

        assert.equal(
          result.httpStatus,
          201,
          JSON.stringify(result.body),
        );

        assert.equal(
          result.body.name,
          "Morro de São João",
        );

        assert.equal(
          result.body.type,
          MunicipalityRegionType.DISTRICT,
        );

        morroId = result.body.id;

        const persisted =
          await prisma.municipalityRegion
            .findUniqueOrThrow({
              where: {
                id: morroId,
              },
            });

        assert.equal(
          persisted.normalizedName,
          "morro de sao joao",
        );

        assert.equal(
          persisted.type,
          MunicipalityRegionType.DISTRICT,
        );
      },
    );

    it(
      "impede distrito duplicado mesmo com variação de maiúsculas e acentos",
      async () => {
        const result = await api(
          "/api/municipality-regions",
          jsonOptions(
            "POST",
            managerAToken,
            {
              name: "MORRO DE SAO JOAO",
            },
          ),
        );

        assert.equal(
          result.httpStatus,
          409,
          JSON.stringify(result.body),
        );
      },
    );

    it(
      "lista somente os distritos do município do gestor",
      async () => {
        await prisma.municipalityRegion.create({
          data: {
            name: "Distrito Município B",
            normalizedName:
              "distrito municipio b",
            type:
              MunicipalityRegionType.DISTRICT,
            municipalityId:
              municipalityBId,
          },
        });

        const result = await api(
          "/api/municipality-regions",
          {
            headers:
              authHeaders(managerAToken),
          },
        );

        assert.equal(
          result.httpStatus,
          200,
          JSON.stringify(result.body),
        );

        assert.equal(
          result.body.data.length,
          2,
        );

        assert.deepEqual(
          result.body.data.map(
            (region: any) =>
              region.name,
          ),
          [
            "Cangas",
            "Morro de São João",
          ],
        );

        for (
          const region of
          result.body.data
        ) {
          assert.equal(
            region.municipalityId,
            municipalityAId,
          );
        }
      },
    );

    it(
      "impede gestor de outro município de consultar distrito",
      async () => {
        const result = await api(
          `/api/municipality-regions/${cangasId}`,
          {
            headers:
              authHeaders(managerBToken),
          },
        );

        assert.equal(
          result.httpStatus,
          404,
          JSON.stringify(result.body),
        );
      },
    );

    it(
      "impede gestor de outro município de alterar distrito",
      async () => {
        const result = await api(
          `/api/municipality-regions/${cangasId}`,
          jsonOptions(
            "PUT",
            managerBToken,
            {
              name: "Cangas Alterado",
            },
          ),
        );

        assert.equal(
          result.httpStatus,
          404,
          JSON.stringify(result.body),
        );

        const persisted =
          await prisma.municipalityRegion
            .findUniqueOrThrow({
              where: {
                id: cangasId,
              },
            });

        assert.equal(
          persisted.name,
          "Cangas",
        );

        assert.equal(
          persisted.municipalityId,
          municipalityAId,
        );
      },
    );

    it(
      "resolve Cangas como distrito de Santa Rosa do Tocantins",
      async () => {
        const result = await api(
          "/api/municipality-regions/available" +
            "?city=CANGAS&state=TO",
        );

        assert.equal(
          result.httpStatus,
          200,
          JSON.stringify(result.body),
        );

        assert.equal(
          result.body.available,
          true,
        );

        assert.equal(
          result.body.municipality.id,
          municipalityAId,
        );

        assert.equal(
          result.body.municipality.name,
          "Santa Rosa do Tocantins",
        );

        assert.equal(
          result.body.matchedRegion.id,
          cangasId,
        );

        assert.equal(
          result.body.matchedRegion.name,
          "Cangas",
        );
      },
    );

    it(
      "resolve o próprio município sem exigir distrito",
      async () => {
        const result = await api(
          "/api/municipality-regions/available" +
            "?city=Santa%20Rosa%20do%20Tocantins" +
            "&state=TO",
        );

        assert.equal(
          result.httpStatus,
          200,
          JSON.stringify(result.body),
        );

        assert.equal(
          result.body.available,
          true,
        );

        assert.equal(
          result.body.municipality.id,
          municipalityAId,
        );

        assert.equal(
          result.body.matchedRegion,
          null,
        );

        assert.deepEqual(
          result.body.regions.map(
            (region: any) =>
              region.name,
          ),
          [
            "Cangas",
            "Morro de São João",
          ],
        );
      },
    );

    it(
      "resolve distrito do endereco quando city e o municipio",
      async () => {
        const result = await api(
          "/api/municipality-regions/available" +
            "?city=Santa%20Rosa%20do%20Tocantins" +
            "&state=TO" +
            "&district=Cangas",
        );

        assert.equal(
          result.httpStatus,
          200,
          JSON.stringify(result.body),
        );

        assert.equal(
          result.body.available,
          true,
        );

        assert.equal(
          result.body.municipality.id,
          municipalityAId,
        );

        assert.equal(
          result.body.matchedRegion.id,
          cangasId,
        );

        assert.equal(
          result.body.matchedRegion.name,
          "Cangas",
        );
      },
    );
    it(
      "distrito desativado deixa de estar disponível publicamente",
      async () => {
        const updateResult = await api(
          `/api/municipality-regions/${morroId}`,
          jsonOptions(
            "PUT",
            managerAToken,
            {
              isActive: false,
            },
          ),
        );

        assert.equal(
          updateResult.httpStatus,
          200,
          JSON.stringify(
            updateResult.body,
          ),
        );

        assert.equal(
          updateResult.body.isActive,
          false,
        );

        const availability =
          await api(
            "/api/municipality-regions/available" +
              "?city=Morro%20de%20Sao%20Joao" +
              "&state=TO",
          );

        assert.equal(
          availability.httpStatus,
          200,
          JSON.stringify(
            availability.body,
          ),
        );

        assert.equal(
          availability.body.available,
          false,
        );
      },
    );
    it(
      "permite o mesmo nome de distrito em municipios diferentes",
      async () => {
        let regionAId = "";
        let regionBId = "";

        try {
          const resultA = await api(
            "/api/municipality-regions",
            jsonOptions(
              "POST",
              managerAToken,
              {
                name: "Distrito Compartilhado",
              },
            ),
          );

          assert.equal(
            resultA.httpStatus,
            201,
            JSON.stringify(resultA.body),
          );

          const resultB = await api(
            "/api/municipality-regions",
            jsonOptions(
              "POST",
              managerBToken,
              {
                name: "Distrito Compartilhado",
              },
            ),
          );

          assert.equal(
            resultB.httpStatus,
            201,
            JSON.stringify(resultB.body),
          );

          regionAId = resultA.body.id;
          regionBId = resultB.body.id;

          assert.notEqual(
            regionAId,
            regionBId,
          );

          assert.equal(
            resultA.body.municipalityId,
            municipalityAId,
          );

          assert.equal(
            resultB.body.municipalityId,
            municipalityBId,
          );

          assert.equal(
            resultA.body.type,
            MunicipalityRegionType.DISTRICT,
          );

          assert.equal(
            resultB.body.type,
            MunicipalityRegionType.DISTRICT,
          );

          const availability = await api(
            "/api/municipality-regions/available" +
              "?city=Distrito%20Compartilhado" +
              "&state=TO",
          );

          assert.equal(
            availability.httpStatus,
            200,
            JSON.stringify(availability.body),
          );

          assert.equal(
            availability.body.available,
            false,
          );
        } finally {
          await prisma.municipalityRegion.deleteMany({
            where: {
              id: {
                in: [
                  regionAId,
                  regionBId,
                ].filter(Boolean),
              },
            },
          });
        }
      },
    );

    it(
      "reutiliza solicitacao quando clientRequestId e repetido",
      async () => {
        const clientRequestId =
          "test-offline-idempotency-sequential";

        const first =
          await createServiceRequestWithMetadata({
            categoryId: "OTHER",
            description:
              "Solicitacao offline idempotente sequencial",
            clientRequestId,
            imageUrls: [
              "/uploads/idempotency-sequential-first.png",
            ],
            latitude: -11.0,
            longitude: -48.0,
            street: "Rua Idempotencia",
            district: "Centro",
            city: "Santa Rosa do Tocantins",
            state: "TO",
            zipCode: "77375000",
            citizenId,
          });

        assert.equal(first.created, true);
        assert.ok(first.serviceRequest);

        const second =
          await createServiceRequestWithMetadata({
            categoryId: "OTHER",
            description:
              "Solicitacao offline idempotente sequencial",
            clientRequestId,
            imageUrls: [
              "/uploads/idempotency-sequential-second.png",
            ],
            latitude: -11.0,
            longitude: -48.0,
            street: "Rua Idempotencia",
            district: "Centro",
            city: "Santa Rosa do Tocantins",
            state: "TO",
            zipCode: "77375000",
            citizenId,
          });

        assert.equal(second.created, false);
        assert.ok(second.serviceRequest);
        assert.equal(
          second.serviceRequest.id,
          first.serviceRequest.id,
        );

        const [
          requestCount,
          imageCount,
          historyCount,
          persisted,
        ] = await Promise.all([
          prisma.serviceRequest.count({
            where: { clientRequestId },
          }),
          prisma.serviceRequestImage.count({
            where: {
              serviceRequestId:
                first.serviceRequest.id,
            },
          }),
          prisma.serviceRequestHistory.count({
            where: {
              serviceRequestId:
                first.serviceRequest.id,
            },
          }),
          prisma.serviceRequest.findUniqueOrThrow({
            where: { clientRequestId },
            select: {
              clientRequestId: true,
              images: {
                select: {
                  imageUrl: true,
                },
              },
            },
          }),
        ]);

        assert.equal(requestCount, 1);
        assert.equal(imageCount, 1);
        assert.equal(historyCount, 1);
        assert.equal(
          persisted.clientRequestId,
          clientRequestId,
        );
        assert.deepEqual(persisted.images, [
          {
            imageUrl:
              "/uploads/idempotency-sequential-first.png",
          },
        ]);
      },
    );

    it(
      "impede duplicidade em criacoes concorrentes com o mesmo clientRequestId",
      async () => {
        const clientRequestId =
          "test-offline-idempotency-concurrent";

        const createAttempt = (imageUrl: string) =>
          createServiceRequestWithMetadata({
            categoryId: "OTHER",
            description:
              "Solicitacao offline idempotente concorrente",
            clientRequestId,
            imageUrls: [imageUrl],
            latitude: -11.0,
            longitude: -48.0,
            street: "Rua Concorrencia",
            district: "Centro",
            city: "Santa Rosa do Tocantins",
            state: "TO",
            zipCode: "77375000",
            citizenId,
          });

        const results = await Promise.all([
          createAttempt(
            "/uploads/idempotency-concurrent-a.png",
          ),
          createAttempt(
            "/uploads/idempotency-concurrent-b.png",
          ),
        ]);

        assert.equal(
          results.filter((result) => result.created)
            .length,
          1,
        );
        assert.equal(
          results.filter((result) => !result.created)
            .length,
          1,
        );

        const serviceRequestIds = new Set(
          results.map((result) => {
            assert.ok(result.serviceRequest);
            return result.serviceRequest.id;
          }),
        );

        assert.equal(serviceRequestIds.size, 1);

        const persisted =
          await prisma.serviceRequest
            .findUniqueOrThrow({
              where: { clientRequestId },
              select: {
                id: true,
                images: {
                  select: {
                    imageUrl: true,
                  },
                },
              },
            });

        const [requestCount, historyCount] =
          await Promise.all([
            prisma.serviceRequest.count({
              where: { clientRequestId },
            }),
            prisma.serviceRequestHistory.count({
              where: {
                serviceRequestId: persisted.id,
              },
            }),
          ]);

        assert.equal(requestCount, 1);
        assert.equal(persisted.images.length, 1);
        assert.equal(historyCount, 1);
      },
    );

    it(
      "reutiliza solicitacao no endpoint e remove upload repetido",
      async () => {
        const clientRequestId =
          "test-http-offline-idempotency";

        let persistedImagePath: string | null = null;

        try {
          const filesBefore =
            await listRootUploadFiles();

          const first = await api(
            "/api/service-requests",
            await serviceRequestMultipartOptions(
              citizenToken,
              clientRequestId,
              "idempotency-http-first.png",
            ),
          );

          assert.equal(
            first.httpStatus,
            201,
            JSON.stringify(first.body),
          );

          assert.equal(typeof first.body.id, "string");
          assert.equal(first.body.images.length, 1);

          const firstImageUrl =
            first.body.images[0].imageUrl;

          assert.equal(
            typeof firstImageUrl,
            "string",
          );

          persistedImagePath =
            resolveUploadedFilePath(firstImageUrl);

          await fs.access(persistedImagePath);

          const filesAfterFirst =
            await listRootUploadFiles();

          assert.equal(
            filesAfterFirst.length,
            filesBefore.length + 1,
          );

          const second = await api(
            "/api/service-requests",
            await serviceRequestMultipartOptions(
              citizenToken,
              clientRequestId,
              "idempotency-http-second.png",
            ),
          );

          assert.equal(
            second.httpStatus,
            200,
            JSON.stringify(second.body),
          );

          assert.equal(
            second.body.id,
            first.body.id,
          );

          const filesAfterSecond =
            await listRootUploadFiles();

          assert.deepEqual(
            filesAfterSecond,
            filesAfterFirst,
          );

          const persistedRequests =
            await prisma.serviceRequest.findMany({
              where: { clientRequestId },
              select: {
                id: true,
                images: {
                  select: {
                    imageUrl: true,
                  },
                },
              },
            });

          assert.equal(persistedRequests.length, 1);
          assert.equal(
            persistedRequests[0].id,
            first.body.id,
          );
          assert.equal(
            persistedRequests[0].images.length,
            1,
          );
          assert.equal(
            persistedRequests[0].images[0].imageUrl,
            firstImageUrl,
          );
        } finally {
          if (persistedImagePath) {
            await fs
              .unlink(persistedImagePath)
              .catch(() => undefined);
          }
        }
      },
    );

    it(
      "vincula district do endereco ao distrito municipal quando city e o municipio",
      async () => {
        const created =
          await createServiceRequest({
            categoryId: "OTHER",
            description:
              "Solicitacao criada em Cangas pelo endereco real",
            imageUrls: [
              "/uploads/test-cangas-address.png",
            ],
            latitude: -11.29482397044417,
            longitude: -47.90883773937821,
            street: "Rua D",
            district: "Cangas",
            city: "Santa Rosa do Tocantins",
            state: "TO",
            zipCode: "77375000",
            citizenId,
          });

        assert.ok(created);

        assert.deepEqual(
          Reflect.get(created, "municipalityRegion"),
          {
            id: cangasId,
            name: "Cangas",
          },
        );

        const persisted =
          await prisma.serviceRequest
            .findUniqueOrThrow({
              where: {
                id: created.id,
              },
              select: {
                municipalityId: true,
                municipalityRegionId: true,
                district: true,
                city: true,
              },
            });

        assert.equal(
          persisted.municipalityId,
          municipalityAId,
        );

        assert.equal(
          persisted.municipalityRegionId,
          cangasId,
        );

        assert.equal(
          persisted.district,
          "Cangas",
        );

        assert.equal(
          persisted.city,
          "santa rosa do tocantins",
        );
      },
    );
    it(
      "mantem municipalityRegionId nulo quando city e o municipio",
      async () => {
        const created =
          await createServiceRequest({
            categoryId: "OTHER",
            description:
              "Solicitacao criada diretamente no municipio",
            imageUrls: [
              "/uploads/test-municipio.png",
            ],
            latitude: -11.0,
            longitude: -48.0,
            street: "Rua Teste",
            district: "Centro",
            city: "Santa Rosa do Tocantins",
            state: "TO",
            zipCode: "77375000",
            citizenId,
          });

        assert.ok(created);

        assert.equal(
          Reflect.get(created, "municipalityRegion"),
          null,
        );

        const persisted =
          await prisma.serviceRequest
            .findUniqueOrThrow({
              where: {
                id: created.id,
              },
              select: {
                municipalityId: true,
                municipalityRegionId: true,
                city: true,
              },
            });

        assert.equal(
          persisted.municipalityId,
          municipalityAId,
        );

        assert.equal(
          persisted.municipalityRegionId,
          null,
        );

        assert.equal(
          persisted.city,
          "santa rosa do tocantins",
        );
      },
    );

    it(
      "vincula solicitacao criada em distrito ao municipio pai",
      async () => {
        const created =
          await createServiceRequest({
            categoryId: "OTHER",
            description:
              "Solicitacao criada no distrito de Cangas",
            imageUrls: [
              "/uploads/test-cangas.png",
            ],
            latitude: -11.0,
            longitude: -48.0,
            street: "Rua de Cangas",
            district: "Centro",
            city: "CANGAS",
            state: "TO",
            zipCode: "77375000",
            citizenId,
          });

        assert.ok(created);

        const expectedRegion = {
          id: cangasId,
          name: "Cangas",
        };

        assert.deepEqual(
          Reflect.get(created, "municipalityRegion"),
          expectedRegion,
        );

        const mine =
          await listMyServiceRequests(
            citizenId,
            {
              page: 1,
              limit: 20,
            },
          );

        const listed = mine.data.find(
          (item) => item.id === created.id,
        );

        assert.ok(listed);

        assert.deepEqual(
          Reflect.get(listed, "municipalityRegion"),
          expectedRegion,
        );

        const detail =
          await findServiceRequestById(
            created.id,
            {
              id: citizenId,
              role: UserRole.CITIZEN,
            },
          );

        assert.deepEqual(
          Reflect.get(detail, "municipalityRegion"),
          expectedRegion,
        );

        const internalList =
          await listServiceRequestsService({
            page: 1,
            limit: 20,
            role: UserRole.MANAGER,
            municipalityId:
              municipalityAId,
          });

        const internalListed =
          internalList.data.find(
            (item) => item.id === created.id,
          );

        assert.ok(internalListed);

        assert.deepEqual(
          Reflect.get(internalListed, "municipalityRegion"),
          expectedRegion,
        );

        const internalDetail =
          await findServiceRequestById(
            created.id,
            {
              id: managerAId,
              role: UserRole.MANAGER,
              municipalityId:
                municipalityAId,
            },
          );

        assert.deepEqual(
          Reflect.get(internalDetail, "municipalityRegion"),
          expectedRegion,
        );

        const mapRequests =
          await listServiceRequestsMap(
            {},
            {
              role: UserRole.MANAGER,
              municipalityId:
                municipalityAId,
            },
          );

        const mapItem =
          mapRequests.find(
            (item) => item.id === created.id,
          );

        assert.ok(mapItem);

        assert.deepEqual(
          Reflect.get(mapItem, "municipalityRegion"),
          expectedRegion,
        );

        await prisma.serviceRequestExecutor.create({
          data: {
            serviceRequestId: created.id,
            executorId,
            assignedById: managerAId,
          },
        });

        const executorRequests =
          await listExecutorServiceRequests(
            executorId,
            {
              page: 1,
              limit: 20,
            },
          );

        const executorItem =
          executorRequests.data.find(
            (item) => item.id === created.id,
          );

        assert.ok(executorItem);

        assert.deepEqual(
          Reflect.get(executorItem, "municipalityRegion"),
          expectedRegion,
        );

        const persisted =
          await prisma.serviceRequest
            .findUniqueOrThrow({
              where: {
                id: created.id,
              },
              select: {
                municipalityId: true,
                municipalityRegionId: true,
                city: true,
                district: true,
              },
            });

        assert.equal(
          persisted.municipalityId,
          municipalityAId,
        );

        assert.equal(
          persisted.municipalityRegionId,
          cangasId,
        );

        assert.equal(
          persisted.city,
          "cangas",
        );

        assert.equal(
          persisted.district,
          "Centro",
        );
      },
    );

    it(
      "nao escolhe municipio quando o nome do distrito e ambiguo",
      async () => {
        const regionA =
          await prisma.municipalityRegion.create({
            data: {
              name: "Distrito Ambiguo",
              normalizedName:
                "distrito ambiguo",
              type:
                MunicipalityRegionType.DISTRICT,
              municipalityId:
                municipalityAId,
            },
          });

        const regionB =
          await prisma.municipalityRegion.create({
            data: {
              name: "Distrito Ambiguo",
              normalizedName:
                "distrito ambiguo",
              type:
                MunicipalityRegionType.DISTRICT,
              municipalityId:
                municipalityBId,
            },
          });

        try {
          await assert.rejects(
            createServiceRequest({
              categoryId: "OTHER",
              description:
                "Solicitacao em distrito ambiguo",
              imageUrls: [
                "/uploads/test-ambiguo.png",
              ],
              latitude: -11.0,
              longitude: -48.0,
              street: "Rua Ambigua",
              district: "Centro",
              city: "Distrito Ambiguo",
              state: "TO",
              zipCode: "77375000",
              citizenId,
            }),
            /municipio|distrito|cidade/i,
          );
        } finally {
          await prisma.municipalityRegion.deleteMany({
            where: {
              id: {
                in: [
                  regionA.id,
                  regionB.id,
                ],
              },
            },
          });
        }
      },
    );
  },
);