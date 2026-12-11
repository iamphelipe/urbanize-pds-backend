import { Prisma, UserAccountStatus, UserRole } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { hashPassword } from "../utils/hash";
import { AppError } from "../errors/AppError";
import {
  isUserIdentityConflict,
  normalizeUserEmail,
  userIdentityConflictMessage,
} from "../utils/userIdentity";

interface UpdateExecutorStatusData {
  userId: string;
  isActive: boolean;
  requesterId: string;
  requesterRole: UserRole;
  requesterMunicipalityId: string;
  requesterDepartmentId?: string;
}

interface UpdateDepartmentManagerStatusData {
  userId: string;
  isActive: boolean;
  requesterId: string;
  requesterRole: UserRole;
  requesterMunicipalityId: string;
}

interface CreateManagerData {
  name: string;
  email: string;
  password: string;
  phone?: string;
  cpf: string;
  birthDate?: string;
  municipalityId: string;
}

interface CreateExecutorData {
  name: string;
  email: string;
  password: string;
  phone?: string;
  cpf: string;
  birthDate?: string;
  departmentManagerMunicipalityId: string;
  departmentManagerDepartmentId: string;
}

interface CreateDepartmentManagerData {
  name: string;
  email: string;
  password: string;
  phone?: string;
  cpf: string;
  birthDate?: string;
  managerMunicipalityId: string;
  departmentId: string;
}

interface ListUsersParams {
  page?: number;
  limit?: number;
  search?: string;
  role?: UserRole;
  roles?: UserRole[];
  municipalityId?: string;
  municipalityFolder?: string;
  isActive?: boolean;
  departmentId?: string;
}

interface UpdateUserRoleData {
  userId: string;
  role: UserRole;
  adminId: string;
}

interface UpdateUserStatusData {
  userId: string;
  isActive: boolean;
  adminId: string;
}

interface UpdateUserData {
  userId: string;
  adminId: string;
  name?: string;
  email?: string;
  confirmEmailChange?: true;
  phone?: string;
  birthDate?: string;
  municipalityId?: string;
  requesterRole: UserRole;
  requesterMunicipalityId?: string | null;
}

interface ResetUserPasswordData {
  userId: string;
  adminId: string;
  newPassword: string;
}

interface UpdateExecutorData {
  userId: string;
  managerId: string;
  managerMunicipalityId: string;
  name?: string;
  phone?: string;
  birthDate?: string;
}

async function assertActiveAdmin(adminId: string) {
  const admin = await prisma.user.findFirst({
    where: {
      id: adminId,
      role: UserRole.ADMIN,
      isActive: true,
    },
    select: {
      id: true,
    },
  });

  if (!admin) {
    throw new AppError(403, "Acesso negado");
  }
}

async function assertUserUpdateRequester({
  requesterId,
  requesterRole,
  requesterMunicipalityId,
}: {
  requesterId: string;
  requesterRole: UserRole;
  requesterMunicipalityId?: string | null;
}) {
  if (requesterRole === UserRole.ADMIN) {
    await assertActiveAdmin(requesterId);
    return;
  }

  if (requesterRole !== UserRole.MANAGER || !requesterMunicipalityId) {
    throw new AppError(403, "Acesso negado");
  }

  const manager = await prisma.user.findUnique({
    where: {
      id: requesterId,
    },
    select: {
      role: true,
      isActive: true,
      municipalityId: true,
      municipality: {
        select: {
          status: true,
        },
      },
    },
  });

  if (
    !manager ||
    manager.role !== UserRole.MANAGER ||
    !manager.isActive ||
    manager.municipalityId !== requesterMunicipalityId ||
    manager.municipality?.status !== "ACTIVE"
  ) {
    throw new AppError(403, "Acesso negado");
  }
}

async function getAvailableNormalizedEmail(email: string, cpf: string) {
  const normalizedEmail = normalizeUserEmail(email);

  const userAlreadyExists = await prisma.user.findFirst({
    where: {
      OR: [
        {
          email: {
            equals: normalizedEmail,
            mode: Prisma.QueryMode.insensitive,
          },
        },
        {
          cpf,
        },
      ],
    },
    select: {
      id: true,
    },
  });

  if (userAlreadyExists) {
    throw new AppError(409, userIdentityConflictMessage);
  }

  return normalizedEmail;
}

async function runWithUserIdentityProtection<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (isUserIdentityConflict(error)) {
      throw new AppError(409, userIdentityConflictMessage);
    }

    throw error;
  }
}

async function createManagerService(data: CreateManagerData) {
  const municipality = await prisma.municipality.findFirst({
    where: {
      id: data.municipalityId,
      status: "ACTIVE",
    },
  });

  if (!municipality) {
    throw new Error("Município não encontrado ou inativo");
  }

  const normalizedEmail = await getAvailableNormalizedEmail(
    data.email,
    data.cpf,
  );

  const passwordHash = await hashPassword(data.password);

  return runWithUserIdentityProtection(() =>
    prisma.user.create({
      data: {
        name: data.name,
        email: normalizedEmail,
        password: passwordHash,
        phone: data.phone,
        cpf: data.cpf,
        birthDate: data.birthDate ? new Date(data.birthDate) : undefined,
        role: UserRole.MANAGER,
        municipalityId: data.municipalityId,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        cpf: true,
        birthDate: true,
        role: true,
        isActive: true,
        municipalityId: true,
        createdAt: true,
        municipality: {
          select: {
            id: true,
            name: true,
            state: true,
            status: true,
          },
        },
      },
    }),
  );
}

async function createExecutorService(data: CreateExecutorData) {
  const department = await prisma.department.findFirst({
    where: {
      id: data.departmentManagerDepartmentId,
      municipalityId: data.departmentManagerMunicipalityId,
      isActive: true,
      municipality: {
        status: "ACTIVE",
      },
    },
    select: {
      id: true,
    },
  });

  if (!department) {
    throw new Error(
      "Secretaria não encontrada, inativa ou não pertence ao município",
    );
  }

  const normalizedEmail = await getAvailableNormalizedEmail(
    data.email,
    data.cpf,
  );

  const passwordHash = await hashPassword(data.password);

  const createExecutor = () => prisma.user.create({
    data: {
      name: data.name,
      email: normalizedEmail,
      password: passwordHash,
      phone: data.phone,
      cpf: data.cpf,
      birthDate: data.birthDate ? new Date(data.birthDate) : undefined,
      role: UserRole.EXECUTOR,
      municipalityId: data.departmentManagerMunicipalityId,
      departmentId: data.departmentManagerDepartmentId,
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      cpf: true,
      birthDate: true,
      role: true,
      isActive: true,
      municipalityId: true,
      departmentId: true,
      createdAt: true,
      department: {
        select: {
          id: true,
          name: true,
          isActive: true,
        },
      },
      municipality: {
        select: {
          id: true,
          name: true,
          state: true,
          status: true,
        },
      },
    },
  });

  return runWithUserIdentityProtection(createExecutor);
}

async function createDepartmentManagerService(
  data: CreateDepartmentManagerData,
) {
  const department = await prisma.department.findFirst({
    where: {
      id: data.departmentId,
      municipalityId: data.managerMunicipalityId,
      isActive: true,
      municipality: {
        status: "ACTIVE",
      },
    },
    select: {
      id: true,
    },
  });

  if (!department) {
    throw new Error(
      "Secretaria não encontrada, inativa ou não pertence ao município",
    );
  }

  const normalizedEmail = await getAvailableNormalizedEmail(
    data.email,
    data.cpf,
  );

  const passwordHash = await hashPassword(data.password);

  const createDepartmentManager = () => prisma.user.create({
    data: {
      name: data.name,
      email: normalizedEmail,
      password: passwordHash,
      phone: data.phone,
      cpf: data.cpf,
      birthDate: data.birthDate ? new Date(data.birthDate) : undefined,
      role: UserRole.DEPARTMENT_MANAGER,
      municipalityId: data.managerMunicipalityId,
      departmentId: data.departmentId,
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      cpf: true,
      birthDate: true,
      role: true,
      isActive: true,
      municipalityId: true,
      departmentId: true,
      createdAt: true,
      department: {
        select: {
          id: true,
          name: true,
          isActive: true,
        },
      },
      municipality: {
        select: {
          id: true,
          name: true,
          state: true,
          status: true,
        },
      },
    },
  });

  return runWithUserIdentityProtection(createDepartmentManager);
}

function citizenAddressInMunicipality({ name, state }: { name: string; state: string }): Prisma.CitizenAddressWhereInput {
  const cityNames = [...new Set([name, name.normalize("NFD").replace(/\p{Diacritic}/gu, "")])];
  return {
    city: { in: cityNames, mode: Prisma.QueryMode.insensitive },
    state: { equals: state, mode: Prisma.QueryMode.insensitive },
  };
}

async function userMunicipalityFolderWhere(folder: string): Promise<Prisma.UserWhereInput> {
  if (folder === "unassigned") {
    const municipalities = await prisma.municipality.findMany({
      select: { name: true, state: true },
    });
    return {
      municipalityId: null,
      ...(municipalities.length > 0 && {
        NOT: {
          role: UserRole.CITIZEN,
          citizenAddress: { is: { OR: municipalities.map(citizenAddressInMunicipality) } },
        },
      }),
    };
  }

  const municipality = await prisma.municipality.findUnique({
    where: { id: folder },
    select: { name: true, state: true },
  });

  if (!municipality) throw new AppError(404, "Município não encontrado.");

  return {
    OR: [
      { municipalityId: folder },
      {
        role: UserRole.CITIZEN,
        municipalityId: null,
        citizenAddress: { is: citizenAddressInMunicipality(municipality) },
      },
    ],
  };
}

async function listUsersService({
  page = 1,
  limit = 10,
  search,
  role,
  roles,
  municipalityId,
  municipalityFolder,
  isActive,
  departmentId,
}: ListUsersParams) {
  const skip = (page - 1) * limit;

  const where: Prisma.UserWhereInput = {
    ...(role && { role }),
    ...(roles && { role: { in: roles } }),
    ...(municipalityId && { municipalityId }),
    ...(typeof isActive === "boolean" && { isActive }),
    ...(departmentId && { departmentId }),
    ...(municipalityFolder && { AND: await userMunicipalityFolderWhere(municipalityFolder) }),

    ...(search && {
      OR: [
        {
          name: {
            contains: search,
            mode: Prisma.QueryMode.insensitive,
          },
        },
        {
          email: {
            contains: search,
            mode: Prisma.QueryMode.insensitive,
          },
        },
        {
          cpf: {
            contains: search,
            mode: Prisma.QueryMode.insensitive,
          },
        },
      ],
    }),
  };

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        cpf: true,
        birthDate: true,
        role: true,
        isActive: true,
        municipalityId: true,
        createdAt: true,
        municipality: {
          select: {
            id: true,
            name: true,
            state: true,
            status: true,
          },
        },
        departmentId: true,
        department: {
          select: {
            id: true,
            name: true,
            isActive: true,
          },
        },
      },
    }),

    prisma.user.count({ where }),
  ]);

  return {
    data: users,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      ...(municipalityFolder && { municipalityFolder }),
    },
  };
}

async function updateUserRoleService({
  userId,
  role,
  adminId,
}: UpdateUserRoleData) {
  await assertActiveAdmin(adminId);

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    select: {
      id: true,
      role: true,
      municipalityId: true,
      departmentId: true,
      sessionVersion: true,
      emailVerifiedAt: true,
    },
  });

  if (!user) {
    throw new Error("Usuário não encontrado");
  }

  if (userId === adminId) {
    throw new Error("Você não pode alterar o próprio cargo");
  }

  const operationalRoles: UserRole[] = [
    UserRole.MANAGER,
    UserRole.DEPARTMENT_MANAGER,
    UserRole.EXECUTOR,
  ];

  if (operationalRoles.includes(user.role) || operationalRoles.includes(role)) {
    throw new Error(
      "Não é permitido alterar cargos operacionais por esta rota",
    );
  }

  if (user.role === role) {
    throw new Error("Não é possível alterar para o cargo atual do usuário");
  }

  return prisma.$transaction(async (tx) => {
    const claim = await tx.user.updateMany({
      where: {
        id: userId,
        role: user.role,
        municipalityId: user.municipalityId,
        departmentId: user.departmentId,
        sessionVersion: user.sessionVersion,
      },
      data: {
        role,
        ...(role === UserRole.CITIZEN &&
          !user.emailVerifiedAt && {
            emailVerifiedAt: new Date(),
          }),
        municipalityId: null,
        departmentId: null,
        sessionVersion: {
          increment: 1,
        },
      },
    });

    if (claim.count !== 1) {
      throw new AppError(409, "Usuário foi alterado por outra operação");
    }

    const updatedUser = await tx.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        municipalityId: true,
        departmentId: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!updatedUser) {
      throw new AppError(409, "Usuário foi alterado por outra operação");
    }

    await tx.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });

    return updatedUser;
  });
}

async function updateUserStatusService({
  userId,
  isActive,
  adminId,
}: UpdateUserStatusData) {
  await assertActiveAdmin(adminId);

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    include: {
      municipality: {
        select: {
          status: true,
        },
      },
      department: {
        select: {
          municipalityId: true,
          isActive: true,
        },
      },
    },
  });

  if (!user) {
    throw new Error("Usuário não encontrado");
  }

  if (userId === adminId) {
    throw new Error("Você não pode alterar o próprio status");
  }

  if (
    isActive &&
    user.role === UserRole.MANAGER &&
    (!user.municipality || user.municipality.status !== "ACTIVE")
  ) {
    throw new Error("Não é possível ativar gestor sem município ativo");
  }

  if (
    isActive &&
    (user.role === UserRole.DEPARTMENT_MANAGER ||
      user.role === UserRole.EXECUTOR) &&
    (!user.municipality ||
      user.municipality.status !== "ACTIVE" ||
      !user.departmentId ||
      !user.department ||
      !user.department.isActive ||
      user.department.municipalityId !== user.municipalityId)
  ) {
    throw new Error(
      "Não é possível ativar usuário operacional sem secretaria ativa e compatível",
    );
  }

  const statusChanged = user.isActive !== isActive;

  return prisma.$transaction(async (tx) => {
    const updatedUser = await tx.user.update({
      where: {
        id: userId,
      },
      data: {
        isActive,
        ...(statusChanged && {
          sessionVersion: {
            increment: 1,
          },
        }),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (statusChanged) {
      await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      });
    }

    return updatedUser;
  });
}

async function updateExecutorStatusService({
  userId,
  isActive,
  requesterId,
  requesterRole,
  requesterMunicipalityId,
  requesterDepartmentId,
}: UpdateExecutorStatusData) {
  if (
    requesterRole !== UserRole.MANAGER &&
    requesterRole !== UserRole.DEPARTMENT_MANAGER
  ) {
    throw new Error("Você não tem permissão para alterar executores");
  }

  if (userId === requesterId) {
    throw new Error("Você não pode alterar o próprio status");
  }

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    include: {
      municipality: {
        select: {
          status: true,
        },
      },
      department: {
        select: {
          municipalityId: true,
          isActive: true,
        },
      },
    },
  });

  if (!user) {
    throw new Error("Executor não encontrado");
  }

  if (user.role !== UserRole.EXECUTOR) {
    throw new Error(
      "Não é permitido alterar por esta rota um usuário que não seja executor",
    );
  }

  if (user.municipalityId !== requesterMunicipalityId) {
    throw new Error("Você não tem permissão para alterar este executor");
  }

  if (
    requesterRole === UserRole.DEPARTMENT_MANAGER &&
    (!requesterDepartmentId || user.departmentId !== requesterDepartmentId)
  ) {
    throw new Error(
      "Você não tem permissão para alterar executor de outra secretaria",
    );
  }

  if (
    isActive &&
    (!user.municipality ||
      user.municipality.status !== "ACTIVE" ||
      !user.departmentId ||
      !user.department ||
      !user.department.isActive ||
      user.department.municipalityId !== user.municipalityId)
  ) {
    throw new Error(
      "Não é possível ativar executor sem secretaria ativa e compatível",
    );
  }

  const statusChanged = user.isActive !== isActive;

  return prisma.$transaction(async (tx) => {
    const updatedUser = await tx.user.update({
      where: {
        id: userId,
      },
      data: {
        isActive,
        ...(statusChanged && {
          sessionVersion: {
            increment: 1,
          },
        }),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        municipalityId: true,
        departmentId: true,
        updatedAt: true,
        department: {
          select: {
            id: true,
            name: true,
            isActive: true,
          },
        },
      },
    });

    if (statusChanged) {
      await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      });
    }

    return updatedUser;
  });
}

async function updateDepartmentManagerStatusService({
  userId,
  isActive,
  requesterId,
  requesterRole,
  requesterMunicipalityId,
}: UpdateDepartmentManagerStatusData) {
  if (requesterRole !== UserRole.MANAGER) {
    throw new Error(
      "Você não tem permissão para alterar responsáveis de secretaria",
    );
  }

  if (userId === requesterId) {
    throw new Error("Você não pode alterar o próprio status");
  }

  const user = await prisma.user.findUnique({
    where: {
      id: userId,
    },
    select: {
      id: true,
      role: true,
      municipalityId: true,
      departmentId: true,
      isActive: true,
      department: {
        select: {
          id: true,
          municipalityId: true,
          isActive: true,
        },
      },
    },
  });

  if (!user) {
    throw new Error("Responsável de secretaria não encontrado");
  }

  if (user.role !== UserRole.DEPARTMENT_MANAGER) {
    throw new Error(
      "Não é permitido alterar por esta rota um usuário que não seja responsável de secretaria",
    );
  }

  if (user.municipalityId !== requesterMunicipalityId) {
    throw new Error(
      "Você não tem permissão para alterar responsável de outro município",
    );
  }

  if (!user.departmentId || !user.department) {
    throw new Error("Responsável não está vinculado a uma secretaria");
  }

  if (user.department.municipalityId !== requesterMunicipalityId) {
    throw new Error(
      "Você não tem permissão para alterar responsável de outro município",
    );
  }

  if (isActive && !user.department.isActive) {
    throw new Error(
      "Não é possível ativar responsável de uma secretaria inativa",
    );
  }

  const statusChanged = user.isActive !== isActive;

  return prisma.$transaction(async (tx) => {
    const updatedUser = await tx.user.update({
      where: {
        id: userId,
      },
      data: {
        isActive,
        ...(statusChanged && {
          sessionVersion: {
            increment: 1,
          },
        }),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        municipalityId: true,
        departmentId: true,
        updatedAt: true,
        department: {
          select: {
            id: true,
            name: true,
            isActive: true,
          },
        },
      },
    });

    if (statusChanged) {
      await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: {
          revokedAt: new Date(),
        },
      });
    }

    return updatedUser;
  });
}

async function updateUserService({
  userId,
  adminId,
  requesterRole,
  requesterMunicipalityId,
  name,
  email,
  confirmEmailChange,
  phone,
  birthDate,
  municipalityId,
}: UpdateUserData) {
  await assertUserUpdateRequester({
    requesterId: adminId,
    requesterRole,
    requesterMunicipalityId,
  });

  if (email !== undefined && requesterRole !== UserRole.ADMIN) {
    throw new AppError(403, "Somente o administrador pode alterar o e-mail de outro usuário.");
  }

  if (userId === adminId) {
    throw new Error("Você não pode editar seu próprio usuário por esta rota");
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error("Usuário não encontrado");
  }

  const normalizedEmail = email === undefined ? undefined : normalizeUserEmail(email);
  const emailChanged = normalizedEmail !== undefined && normalizedEmail !== normalizeUserEmail(user.email);
  if (emailChanged) {
    if (!confirmEmailChange) throw new AppError(400, "Confirme que o novo e-mail pertence ao titular da conta.");
    if (user.accountStatus !== UserAccountStatus.ACTIVE) {
      throw new AppError(409, "Não é possível alterar o e-mail de uma conta em processo de exclusão.");
    }
  }

  if (municipalityId !== undefined && user.role === UserRole.ADMIN) {
    throw new AppError(
      400,
      "Não é permitido vincular administrador a município",
    );
  }

  const municipalityChanged =
    municipalityId !== undefined && municipalityId !== user.municipalityId;

  const operationalRoles: UserRole[] = [
    UserRole.MANAGER,
    UserRole.DEPARTMENT_MANAGER,
    UserRole.EXECUTOR,
  ];

  if (municipalityChanged && operationalRoles.includes(user.role)) {
    throw new Error(
      "Não é permitido alterar o município de usuários com cargo operacional por esta rota",
    );
  }

  if (requesterRole === UserRole.MANAGER) {
    if (!requesterMunicipalityId) {
      throw new Error("Gestor não está vinculado a nenhum município");
    }

    if (user.municipalityId !== requesterMunicipalityId) {
      throw new Error("Você não tem permissão para editar este usuário");
    }

    if (user.role !== UserRole.CITIZEN && user.role !== UserRole.EXECUTOR) {
      throw new Error("Gestor só pode editar cidadãos e executores");
    }

    if (municipalityId) {
      throw new Error("Gestor não pode alterar município do usuário");
    }
  }

  if (municipalityId) {
    const municipality = await prisma.municipality.findFirst({
      where: {
        id: municipalityId,
        status: "ACTIVE",
      },
    });

    if (!municipality) {
      throw new Error("Município não encontrado ou inativo");
    }
  }

  return runWithUserIdentityProtection(() => prisma.$transaction(async (tx) => {
    const changedAt = new Date();
    if (emailChanged) {
      const existing = await tx.user.findFirst({
        where: { id: { not: userId }, email: { equals: normalizedEmail, mode: "insensitive" } },
        select: { id: true },
      });
      if (existing) throw new AppError(409, "Este e-mail já está em uso.");
    }
    const claim = await tx.user.updateMany({
      where: {
        id: userId,
        role: user.role,
        municipalityId: user.municipalityId,
        departmentId: user.departmentId,
        sessionVersion: user.sessionVersion,
        ...(emailChanged && { email: user.email, accountStatus: UserAccountStatus.ACTIVE }),
      },
      data: {
        ...(name && { name }),
        ...(emailChanged && { email: normalizedEmail, emailVerifiedAt: changedAt }),
        ...(phone !== undefined && { phone }),
        ...(birthDate && { birthDate: new Date(birthDate) }),
        ...(municipalityId && { municipalityId }),
        ...((municipalityChanged || emailChanged) && {
          sessionVersion: {
            increment: 1,
          },
        }),
      },
    });

    if (claim.count !== 1) {
      throw new AppError(409, "Usuário foi alterado por outra operação");
    }

    const updatedUser = await tx.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        cpf: true,
        birthDate: true,
        role: true,
        isActive: true,
        municipalityId: true,
        createdAt: true,
        updatedAt: true,
        municipality: {
          select: {
            id: true,
            name: true,
            state: true,
            status: true,
          },
        },
      },
    });

    if (!updatedUser) {
      throw new AppError(409, "Usuário foi alterado por outra operação");
    }

    if (municipalityChanged || emailChanged) {
      await tx.refreshToken.updateMany({
        where: {
          userId,
          revokedAt: null,
        },
        data: {
          revokedAt: changedAt,
        },
      });
    }

    if (emailChanged) {
      await tx.passwordRecovery.deleteMany({ where: { userId } });
      await tx.pendingCitizenEmailChange.deleteMany({ where: { userId } });
      await tx.pendingSocialAuthentication.deleteMany({ where: { targetUserId: userId } });
    }

    return updatedUser;
  }));
}

async function resetUserPasswordService({
  userId,
  adminId,
  newPassword,
}: ResetUserPasswordData) {
  await assertActiveAdmin(adminId);

  if (userId === adminId) {
    throw new Error("Você não pode resetar a própria senha por esta rota");
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error("Usuário não encontrado");
  }

  const passwordHash = await hashPassword(newPassword);

  return prisma.$transaction(async (tx) => {
    const updatedUser = await tx.user.update({
      where: {
        id: userId,
      },
      data: {
        password: passwordHash,
        sessionVersion: {
          increment: 1,
        },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        updatedAt: true,
      },
    });

    await tx.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });

    return updatedUser;
  });
}

async function updateExecutorService({
  userId,
  managerId,
  managerMunicipalityId,
  name,
  phone,
  birthDate,
}: UpdateExecutorData) {
  if (userId === managerId) {
    throw new Error("Você não pode editar seu próprio usuário por esta rota");
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error("Executor não encontrado");
  }

  if (user.role !== UserRole.EXECUTOR) {
    throw new Error(
      "Não é permitido editar por esta rota um usuário que não seja executor",
    );
  }

  if (user.municipalityId !== managerMunicipalityId) {
    throw new Error("Você não tem permissão para editar este executor");
  }

  return prisma.user.update({
    where: { id: userId },
    data: {
      ...(name && { name }),
      ...(phone !== undefined && { phone }),
      ...(birthDate && { birthDate: new Date(birthDate) }),
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      cpf: true,
      birthDate: true,
      role: true,
      isActive: true,
      municipalityId: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}

export {
  createManagerService,
  createExecutorService,
  createDepartmentManagerService,
  listUsersService,
  updateUserRoleService,
  updateUserStatusService,
  updateExecutorStatusService,
  updateDepartmentManagerStatusService,
  updateUserService,
  resetUserPasswordService,
  updateExecutorService,
};
