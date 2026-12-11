import { MunicipalityStatus, Prisma } from "@prisma/client";

import { AppError } from "../errors/AppError";

import { prisma } from "../lib/prisma";

interface DepartmentCategoryInput {
  id?: string;
  name: string;
  description?: string | null;
}

interface CreateDepartmentData {
  name: string;
  description?: string;
  categories?: DepartmentCategoryInput[];
}

interface UpdateDepartmentData {
  name?: string;
  description?: string | null;
  isActive?: boolean;
  categories?: DepartmentCategoryInput[];
}

interface ListDepartmentsFilters {
  page: number;
  limit: number;
  search?: string;
  isActive?: boolean;
}

function isUniqueConstraintError(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

const lowercaseDepartmentWords = new Set(["de", "da", "do", "das", "dos", "e"]);

function capitalizeDepartmentWord(value: string) {
  if (!value) {
    return value;
  }

  return value.charAt(0).toLocaleUpperCase("pt-BR") + value.slice(1);
}

function formatDepartmentName(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("pt-BR")
    .split(/\s+/)
    .map((word, index) => {
      if (index > 0 && lowercaseDepartmentWords.has(word)) {
        return word;
      }

      return word
        .split("-")
        .map((part) => capitalizeDepartmentWord(part))
        .join("-");
    })
    .join(" ");
}

function formatServiceCategoryName(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function normalizeServiceCategoryName(value: string) {
  return formatServiceCategoryName(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}

function prepareServiceCategories(categories: DepartmentCategoryInput[]) {
  const normalizedNames = new Set<string>();

  return categories.map((category) => {
    const name = formatServiceCategoryName(category.name);
    const normalizedName = normalizeServiceCategoryName(name);

    if (normalizedName === "outros") {
      throw new AppError(
        400,
        "A categoria Outros é reservada para triagem manual",
      );
    }

    if (normalizedNames.has(normalizedName)) {
      throw new AppError(
        400,
        `A categoria ${name} foi informada mais de uma vez`,
      );
    }

    normalizedNames.add(normalizedName);

    return {
      id: category.id,
      name,
      normalizedName,
      description: category.description?.trim() || null,
    };
  });
}

async function syncDepartmentServiceCategories(
  tx: Prisma.TransactionClient,
  municipalityId: string,
  departmentId: string,
  categories: DepartmentCategoryInput[],
) {
  const preparedCategories = prepareServiceCategories(categories);
  const currentCategories = await tx.serviceCategory.findMany({
    where: {
      municipalityId,
      departmentId,
    },
    select: {
      id: true,
    },
  });
  const currentCategoryIds = new Set(
    currentCategories.map((category) => category.id),
  );
  const selectedCategoryIds: string[] = [];

  for (const category of preparedCategories) {
    if (category.id && !currentCategoryIds.has(category.id)) {
      throw new AppError(
        404,
        "Categoria não encontrada ou não pertence a esta secretaria",
      );
    }

    const categoryWithSameName = await tx.serviceCategory.findUnique({
      where: {
        departmentId_normalizedName: {
          departmentId,
          normalizedName: category.normalizedName,
        },
      },
      select: {
        id: true,
        isActive: true,
      },
    });

    if (
      categoryWithSameName &&
      categoryWithSameName.id !== category.id &&
      category.id !== undefined
    ) {
      throw new AppError(
        409,
        `A categoria ${category.name} já existe nesta secretaria`,
      );
    }

    const persistedCategory = category.id
      ? await tx.serviceCategory.update({
          where: { id: category.id },
          data: {
            name: category.name,
            normalizedName: category.normalizedName,
            description: category.description,
            isActive: true,
          },
          select: { id: true },
        })
      : categoryWithSameName
        ? await tx.serviceCategory.update({
            where: { id: categoryWithSameName.id },
            data: {
              departmentId,
              name: category.name,
              description: category.description,
              isActive: true,
            },
            select: { id: true },
          })
        : await tx.serviceCategory.create({
            data: {
              municipalityId,
              departmentId,
              name: category.name,
              normalizedName: category.normalizedName,
              description: category.description,
            },
            select: { id: true },
          });

    selectedCategoryIds.push(persistedCategory.id);
  }

  await tx.serviceCategory.updateMany({
    where: {
      municipalityId,
      departmentId,
      isActive: true,
      ...(selectedCategoryIds.length > 0
        ? { id: { notIn: selectedCategoryIds } }
        : {}),
    },
    data: {
      isActive: false,
    },
  });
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
    throw new Error("Município não encontrado ou inativo");
  }
}

const departmentWithCategoriesInclude = {
  municipality: { select: { id: true, name: true, state: true } },
  serviceCategories: {
    where: {
      isActive: true,
    },
    select: {
      id: true,
      name: true,
      description: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: {
      name: "asc" as const,
    },
  },
  _count: {
    select: {
      users: true,
      serviceRequests: true,
      serviceCategories: {
        where: {
          isActive: true,
        },
      },
    },
  },
} satisfies Prisma.DepartmentInclude;

async function createDepartment(
  municipalityId: string,
  data: CreateDepartmentData,
) {
  await ensureActiveMunicipality(municipalityId);

  const formattedName = formatDepartmentName(data.name);

  const departmentAlreadyExists = await prisma.department.findFirst({
    where: {
      municipalityId,
      name: {
        equals: formattedName,
        mode: "insensitive",
      },
    },
  });

  if (departmentAlreadyExists) {
    throw new AppError(409, "Secretaria já cadastrada neste município");
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const department = await tx.department.create({
        data: {
          municipalityId,
          name: formattedName,
          description: data.description?.trim() || null,
        },
      });

      await syncDepartmentServiceCategories(
        tx,
        municipalityId,
        department.id,
        data.categories ?? [],
      );

      return tx.department.findUniqueOrThrow({
        where: { id: department.id },
        include: departmentWithCategoriesInclude,
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AppError(409, "Secretaria já cadastrada neste município");
    }

    throw error;
  }
}

async function listDepartments(
  municipalityId: string | undefined,
  filters: ListDepartmentsFilters,
) {
  const { page, limit, search, isActive } = filters;
  const skip = (page - 1) * limit;

  const where: Prisma.DepartmentWhereInput = {
    municipalityId,
    ...(isActive !== undefined && { isActive }),
    ...(search && {
      OR: [
        {
          name: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          description: {
            contains: search,
            mode: "insensitive",
          },
        },
      ],
    }),
  };

  const [departments, total] = await Promise.all([
    prisma.department.findMany({
      where,
      skip,
      take: limit,
      orderBy: {
        name: "asc",
      },
      include: departmentWithCategoriesInclude,
    }),
    prisma.department.count({ where }),
  ]);

  return {
    data: departments,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

async function findDepartmentById(
  municipalityId: string,
  departmentId: string,
) {
  const department = await prisma.department.findFirst({
    where: {
      id: departmentId,
      municipalityId,
    },
    include: departmentWithCategoriesInclude,
  });

  if (!department) {
    throw new Error("Secretaria não encontrada");
  }

  return department;
}

async function updateDepartment(
  municipalityId: string,
  departmentId: string,
  data: UpdateDepartmentData,
) {
  await ensureActiveMunicipality(municipalityId);

  const department = await prisma.department.findFirst({
    where: {
      id: departmentId,
      municipalityId,
    },
  });

  if (!department) {
    throw new Error("Secretaria não encontrada");
  }

  const formattedName = data.name ? formatDepartmentName(data.name) : undefined;

  if (formattedName) {
    const departmentAlreadyExists = await prisma.department.findFirst({
      where: {
        id: {
          not: departmentId,
        },
        municipalityId,
        name: {
          equals: formattedName,
          mode: "insensitive",
        },
      },
    });

    if (departmentAlreadyExists) {
      throw new AppError(409, "Já existe outra secretaria com este nome");
    }
  }

  const statusChanged =
    data.isActive !== undefined && data.isActive !== department.isActive;

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.department.update({
        where: {
          id: departmentId,
        },
        data: {
          ...(formattedName && { name: formattedName }),
          ...(data.description !== undefined && {
            description: data.description?.trim() || null,
          }),
          ...(data.isActive !== undefined && {
            isActive: data.isActive,
          }),
        },
      });

      if (data.categories !== undefined) {
        await syncDepartmentServiceCategories(
          tx,
          municipalityId,
          departmentId,
          data.categories,
        );
      }

      if (statusChanged) {
        await tx.user.updateMany({
          where: {
            departmentId,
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
              departmentId,
            },
          },
          data: {
            revokedAt: new Date(),
          },
        });
      }

      return tx.department.findUniqueOrThrow({
        where: { id: departmentId },
        include: departmentWithCategoriesInclude,
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new AppError(
        409,
        "Já existe outra secretaria com este nome no município ou uma categoria com este nome nesta secretaria",
      );
    }

    throw error;
  }
}

async function listAvailableServiceCategories(city: string, state: string) {
  const municipality = await prisma.municipality.findFirst({
    where: {
      name: {
        equals: city.trim(),
        mode: "insensitive",
      },
      state: state.trim().toUpperCase(),
      status: MunicipalityStatus.ACTIVE,
      users: {
        some: {
          role: "MANAGER",
          isActive: true,
        },
      },
    },
    select: {
      id: true,
      name: true,
      state: true,
    },
  });

  if (!municipality) {
    throw new AppError(
      404,
      "Esta cidade ainda não possui uma prefeitura ativa com gestor cadastrado no Urbanize",
    );
  }

  const categories = await prisma.serviceCategory.findMany({
    where: {
      municipalityId: municipality.id,
      isActive: true,
      department: {
        municipalityId: municipality.id,
        isActive: true,
      },
    },
    select: {
      id: true,
      name: true,
      description: true,
      department: {
        select: {
          id: true,
          name: true,
        },
      },
    },
    orderBy: {
      name: "asc",
    },
  });

  return {
    municipality: {
      id: municipality.id,
      name: municipality.name,
      state: municipality.state,
    },
    categories: [
      ...categories.map((category) => ({
        ...category,
        routesAutomatically: true,
      })),
      {
        id: null,
        name: "Outros",
        description:
          "Use esta opção quando nenhuma categoria representar a solicitação.",
        routesAutomatically: false,
        department: null,
      },
    ],
  };
}

export {
  createDepartment,
  listDepartments,
  findDepartmentById,
  updateDepartment,
  listAvailableServiceCategories,
};
