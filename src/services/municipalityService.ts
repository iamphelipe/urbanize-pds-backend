import { Prisma, MunicipalityStatus } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { AppError } from "../errors/AppError";

interface CreateMunicipalityData {
  name: string;
  state: string;
}

interface UpdateMunicipalityData {
  name?: string;
  state?: string;
  status?: MunicipalityStatus;
}

interface ListMunicipalitiesFilters {
  page: number;
  limit: number;
  search?: string;
  status?: MunicipalityStatus;
}

interface CheckMunicipalityAvailabilityData {
  city: string;
  state: string;
}

const lowercaseMunicipalityWords = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
]);

function capitalizeMunicipalityWord(value: string) {
  if (!value) {
    return value;
  }

  return value.charAt(0).toLocaleUpperCase("pt-BR") + value.slice(1);
}

function formatMunicipalityName(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("pt-BR")
    .split(/\s+/)
    .map((word, index) => {
      if (index > 0 && lowercaseMunicipalityWords.has(word)) {
        return word;
      }

      return word
        .split("-")
        .map((part) => capitalizeMunicipalityWord(part))
        .join("-");
    })
    .join(" ");
}

function normalizeMunicipalityName(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

async function assertMunicipalityNameAvailable(
  tx: Prisma.TransactionClient,
  name: string,
  state: string,
  exceptId?: string,
) {
  const candidates = await tx.municipality.findMany({
    where: {
      state,
      ...(exceptId && { id: { not: exceptId } }),
    },
    select: { name: true },
  });

  if (candidates.some((item) => normalizeMunicipalityName(item.name) === normalizeMunicipalityName(name))) {
    throw new AppError(409, "Já existe outro município/prefeitura com estes dados");
  }
}

async function createMunicipality(data: CreateMunicipalityData) {
  const formattedName = formatMunicipalityName(data.name);
  const normalizedState = data.state.trim().toUpperCase();

  return prisma.$transaction(async (tx) => {
    // Serialize municipal writes, including simultaneous accent variants and renames.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(197311, 1)`;
    await assertMunicipalityNameAvailable(tx, formattedName, normalizedState);
    return tx.municipality.create({
      data: { name: formattedName, state: normalizedState },
    });
  });
}

async function listMunicipalities(filters: ListMunicipalitiesFilters) {
  const { page, limit, search, status } = filters;

  const skip = (page - 1) * limit;

  const where: Prisma.MunicipalityWhereInput = {
    ...(status && { status }),

    ...(search && {
      OR: [
        {
          name: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          state: {
            contains: search,
            mode: "insensitive",
          },
        },
      ],
    }),
  };

  const [municipalities, total] = await Promise.all([
    prisma.municipality.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        createdAt: "desc",
      },
      include: {
        _count: {
          select: {
            users: true,
            requests: true,
          },
        },
      },
    }),

    prisma.municipality.count({ where }),
  ]);

  return {
    data: municipalities,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function checkMunicipalityAvailability(
  data: CheckMunicipalityAvailabilityData,
) {
  const normalizedCity = normalizeMunicipalityName(data.city);
  const normalizedState = data.state.trim().toUpperCase();

  const municipalities = await prisma.municipality.findMany({
    where: {
      state: normalizedState,
      status: MunicipalityStatus.ACTIVE,
    },
    select: {
      id: true,
      name: true,
      state: true,
      status: true,
    },
  });

  const municipality = municipalities.find(
    (item) => normalizeMunicipalityName(item.name) === normalizedCity,
  );

  if (!municipality) {
    return {
      available: false,
      message:
        "Infelizmente sua cidade ainda não conta com os serviços Urbanize.",
    };
  }

  return {
    available: true,
    municipality,
  };
}

async function findMunicipalityById(id: string) {
  const municipality = await prisma.municipality.findUnique({
    where: { id },
    include: {
      users: {
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          isActive: true,
          createdAt: true,
        },
      },
      _count: {
        select: {
          requests: true,
        },
      },
    },
  });

  if (!municipality) {
    throw new Error("Município/prefeitura não encontrado");
  }

  return municipality;
}

async function updateMunicipality(id: string, data: UpdateMunicipalityData) {
  const formattedName = data.name
    ? formatMunicipalityName(data.name)
    : undefined;
  const normalizedState = data.state?.trim().toUpperCase();

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(197311, 1)`;
    const municipality = await tx.municipality.findUnique({
      where: { id },
    });

    if (!municipality) {
      throw new AppError(404, "Município/prefeitura não encontrado");
    }

    if (formattedName || normalizedState) {
      await assertMunicipalityNameAvailable(
        tx,
        formattedName ?? municipality.name,
        normalizedState ?? municipality.state,
        id,
      );
    }

    const statusChanged = data.status !== undefined && data.status !== municipality.status;

    const updatedMunicipality = await tx.municipality.update({
      where: {
        id,
      },
      data: {
        ...(formattedName && { name: formattedName }),
        ...(normalizedState && { state: normalizedState }),
        ...(data.status !== undefined && {
          status: data.status,
        }),
      },
    });

    if (statusChanged) {
      await tx.user.updateMany({
        where: {
          municipalityId: id,
        },
        data: {
          sessionVersion: {
            increment: 1,
          },
        },
      });

      await tx.refreshToken.updateMany({
        where: {
          revokedAt: null,
          user: {
            municipalityId: id,
          },
        },
        data: {
          revokedAt: new Date(),
        },
      });
    }

    return updatedMunicipality;
  });
}

async function deleteMunicipality(id: string) {
  const municipality = await prisma.municipality.findUnique({
    where: { id },
    include: {
      _count: {
        select: {
          users: true,
          requests: true,
        },
      },
    },
  });

  if (!municipality) {
    throw new Error("Município/prefeitura não encontrado");
  }

  if (municipality._count.users > 0 || municipality._count.requests > 0) {
    throw new Error(
      "Não é possível excluir este município, pois ele possui usuários ou solicitações vinculadas",
    );
  }

  await prisma.municipality.delete({
    where: { id },
  });

  return {
    message: "Município/prefeitura excluído com sucesso",
  };
}

export {
  createMunicipality,
  listMunicipalities,
  checkMunicipalityAvailability,
  findMunicipalityById,
  updateMunicipality,
  deleteMunicipality,
};
