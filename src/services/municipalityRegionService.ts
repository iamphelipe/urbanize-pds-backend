import {
  MunicipalityRegionType,
  MunicipalityStatus,
  Prisma,
} from "@prisma/client";

import { AppError } from "../errors/AppError";
import { prisma } from "../lib/prisma";

interface CreateMunicipalityRegionData {
  name: string;
}

interface UpdateMunicipalityRegionData {
  name?: string;
  isActive?: boolean;
}

interface ListMunicipalityRegionsFilters {
  page: number;
  limit: number;
  search?: string;
  isActive?: boolean;
}

const lowercaseRegionWords = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "e",
]);

function capitalizeRegionWord(value: string) {
  if (!value) {
    return value;
  }

  return value.charAt(0).toLocaleUpperCase("pt-BR") + value.slice(1);
}

function formatMunicipalityRegionName(value: string) {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("pt-BR")
    .split(" ")
    .map((word, index) => {
      if (index > 0 && lowercaseRegionWords.has(word)) {
        return word;
      }

      return word
        .split("-")
        .map((part) => capitalizeRegionWord(part))
        .join("-");
    })
    .join(" ");
}

function normalizeMunicipalityRegionName(value: string) {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isUniqueConstraintError(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

async function ensureActiveMunicipality(municipalityId: string) {
  const municipality = await prisma.municipality.findFirst({
    where: {
      id: municipalityId,
      status: MunicipalityStatus.ACTIVE,
    },
    select: {
      id: true,
    },
  });

  if (!municipality) {
    throw new AppError(404, "Município não encontrado ou inativo");
  }
}

const regionWithCountInclude = {
  _count: {
    select: {
      serviceRequests: true,
    },
  },
} satisfies Prisma.MunicipalityRegionInclude;

async function createMunicipalityRegion(
  municipalityId: string,
  data: CreateMunicipalityRegionData,
) {
  await ensureActiveMunicipality(municipalityId);

  const name = formatMunicipalityRegionName(data.name);
  const normalizedName = normalizeMunicipalityRegionName(name);

  const regionAlreadyExists = await prisma.municipalityRegion.findUnique({
    where: {
      municipalityId_normalizedName: {
        municipalityId,
        normalizedName,
      },
    },
    select: {
      id: true,
    },
  });

  if (regionAlreadyExists) {
    throw new AppError(409, "Distrito já cadastrado neste município");
  }

  try {
    return await prisma.municipalityRegion.create({
      data: {
        municipalityId,
        name,
        normalizedName,
        type: MunicipalityRegionType.DISTRICT,
      },
      include: regionWithCountInclude,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AppError(409, "Distrito já cadastrado neste município");
    }

    throw error;
  }
}

async function listMunicipalityRegions(
  municipalityId: string,
  filters: ListMunicipalityRegionsFilters,
) {
  await ensureActiveMunicipality(municipalityId);

  const {
    page,
    limit,
    search,
    isActive,
  } = filters;

  const skip = (page - 1) * limit;

  const normalizedSearch = search
    ? normalizeMunicipalityRegionName(search)
    : undefined;

  const where: Prisma.MunicipalityRegionWhereInput = {
    municipalityId,
    type: MunicipalityRegionType.DISTRICT,

    ...(isActive !== undefined && {
      isActive,
    }),

    ...(search && {
      OR: [
        {
          name: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          normalizedName: {
            contains: normalizedSearch,
          },
        },
      ],
    }),
  };

  const [regions, total] = await Promise.all([
    prisma.municipalityRegion.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        name: "asc",
      },
      include: regionWithCountInclude,
    }),

    prisma.municipalityRegion.count({
      where,
    }),
  ]);

  return {
    data: regions,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function findMunicipalityRegionById(
  municipalityId: string,
  regionId: string,
) {
  await ensureActiveMunicipality(municipalityId);

  const region = await prisma.municipalityRegion.findFirst({
    where: {
      id: regionId,
      municipalityId,
      type: MunicipalityRegionType.DISTRICT,
    },
    include: regionWithCountInclude,
  });

  if (!region) {
    throw new AppError(404, "Distrito não encontrado");
  }

  return region;
}

async function updateMunicipalityRegion(
  municipalityId: string,
  regionId: string,
  data: UpdateMunicipalityRegionData,
) {
  await ensureActiveMunicipality(municipalityId);

  const region = await prisma.municipalityRegion.findFirst({
    where: {
      id: regionId,
      municipalityId,
      type: MunicipalityRegionType.DISTRICT,
    },
  });

  if (!region) {
    throw new AppError(404, "Distrito não encontrado");
  }

  const name = data.name
    ? formatMunicipalityRegionName(data.name)
    : undefined;

  const normalizedName = name
    ? normalizeMunicipalityRegionName(name)
    : undefined;

  if (
    normalizedName !== undefined &&
    normalizedName !== region.normalizedName
  ) {
    const regionWithSameName = await prisma.municipalityRegion.findUnique({
      where: {
        municipalityId_normalizedName: {
          municipalityId,
          normalizedName,
        },
      },
      select: {
        id: true,
      },
    });

    if (regionWithSameName && regionWithSameName.id !== regionId) {
      throw new AppError(
        409,
        "Já existe outro distrito com este nome neste município",
      );
    }
  }

  try {
    return await prisma.municipalityRegion.update({
      where: {
        id: regionId,
      },
      data: {
        ...(name !== undefined && {
          name,
        }),

        ...(normalizedName !== undefined && {
          normalizedName,
        }),

        ...(data.isActive !== undefined && {
          isActive: data.isActive,
        }),
      },
      include: regionWithCountInclude,
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AppError(
        409,
        "Já existe outro distrito com este nome neste município",
      );
    }

    throw error;
  }
}

async function listAvailableMunicipalityRegions(
  city: string,
  state: string,
  district?: string,
) {
  const normalizedLocation = normalizeMunicipalityRegionName(city);
  const normalizedDistrict = district
    ? normalizeMunicipalityRegionName(district)
    : null;
  const normalizedState = state.trim().toUpperCase();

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

      regions: {
        where: {
          isActive: true,
          type: MunicipalityRegionType.DISTRICT,
        },
        select: {
          id: true,
          name: true,
          normalizedName: true,
          type: true,
          isActive: true,
        },
        orderBy: {
          name: "asc",
        },
      },
    },
  });

  const municipalityByName = municipalities.find(
    (municipality) =>
      normalizeMunicipalityRegionName(municipality.name) ===
      normalizedLocation,
  );

  if (municipalityByName) {
    const matchedRegion = normalizedDistrict
      ? municipalityByName.regions.find(
          (region) =>
            region.normalizedName === normalizedDistrict,
        ) ?? null
      : null;

    const {
      regions,
      ...municipality
    } = municipalityByName;

    return {
      available: true,
      municipality,
      matchedRegion,
      regions,
    };
  }

  const districtMatches = municipalities.flatMap((municipality) =>
    municipality.regions
      .filter(
        (region) =>
          region.normalizedName === normalizedLocation,
      )
      .map((region) => ({
        municipality,
        region,
      })),
  );

  if (districtMatches.length === 0) {
    return {
      available: false,
      message:
        "Infelizmente esta cidade ou distrito ainda não conta com os serviços Urbanize.",
    };
  }

  if (districtMatches.length > 1) {
    return {
      available: false,
      message:
        "Não foi possível identificar o município deste distrito com segurança.",
    };
  }

  const match = districtMatches[0];

  const {
    regions,
    ...municipality
  } = match.municipality;

  return {
    available: true,
    municipality,
    matchedRegion: match.region,
    regions,
  };
}

export {
  createMunicipalityRegion,
  findMunicipalityRegionById,
  listAvailableMunicipalityRegions,
  normalizeMunicipalityRegionName,
  listMunicipalityRegions,
  updateMunicipalityRegion,
};