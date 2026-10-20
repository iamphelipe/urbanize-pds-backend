import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { ZodError } from "zod";
import fs from "node:fs/promises";
import { AppError } from "../errors/AppError";

type HttpError = Error & {
  status?: number;
  type?: string;
};

function getUploadedFiles(request: Request): Express.Multer.File[] {
  if (Array.isArray(request.files)) {
    return request.files;
  }

  if (request.files) {
    return Object.values(request.files).flat();
  }

  if (request.file) {
    return [request.file];
  }

  return [];
}

async function removeFilesFromFailedRequest(request: Request) {
  const filePaths = [
    ...new Set(
      getUploadedFiles(request)
        .map((file) => file.path)
        .filter(Boolean),
    ),
  ];

  await Promise.allSettled(filePaths.map((filePath) => fs.unlink(filePath)));
}

const forbiddenMessages = [
  "permissao",
  "permissão",
  "acesso negado",
  "nao pode",
  "não pode",
  "so pode",
  "só pode",
];

const badRequestMessages = [
  "invalido",
  "inválido",
  "invalida",
  "inválida",
  "inativo",
  "inativa",
  "ja cadastrado",
  "já cadastrado",
  "ja cadastrada",
  "já cadastrada",
  "ja existe",
  "já existe",
  "nao possui",
  "não possui",
  "nao e permitido",
  "não é permitido",
  "nao esta vinculado",
  "não está vinculado",
  "nao e possivel",
  "não é possível",
  "obrigatorio",
  "obrigatória",
  "obrigatorio",
  "incorreto",
  "incorreta",
  "diferente",
  "em uso",
  "utilizado",
  "utilizada",
  "nao esta aguardando",
  "não está aguardando",
  "ja foi revisada",
  "já foi revisada",
];

function getStatusCode(message: string) {
  const normalizedMessage = message.toLowerCase();

  if (forbiddenMessages.some((item) => normalizedMessage.includes(item))) {
    return 403;
  }

  if (
    normalizedMessage.includes("nao encontrado") ||
    normalizedMessage.includes("não encontrado") ||
    normalizedMessage.includes("nao encontrada") ||
    normalizedMessage.includes("não encontrada")
  ) {
    return 404;
  }

  if (badRequestMessages.some((item) => normalizedMessage.includes(item))) {
    return 400;
  }

  return 500;
}

type ErrorLogOptions = {
  statusCode: number;
  category: string;
  details?: unknown;
};

function logRequestError(
  error: HttpError,
  request: Request,
  options: ErrorLogOptions,
) {
  const logLines = [
    "",
    "[Urbanize Backend Error]",
    `${request.method} ${request.path}`,
    `Status: ${options.statusCode}`,
    `Category: ${options.category}`,
    `Name: ${error.name || "Error"}`,
    `Message: ${error.message || "Erro sem mensagem"}`,
  ];

  console.error(logLines.join("\n"));

  if (options.details !== undefined) {
    console.error("[Urbanize Backend Error Details]", options.details);
  }

  if (process.env.NODE_ENV !== "production" && error.stack) {
    console.error("[Urbanize Backend Error Stack]", error.stack);
  }
}

export async function errorMiddleware(
  error: HttpError,
  request: Request,
  response: Response,
  next: NextFunction,
) {
  await removeFilesFromFailedRequest(request);

  if (error.type === "entity.parse.failed") {
    logRequestError(error, request, {
      statusCode: 400,
      category: "INVALID_JSON",
    });

    return response.status(400).json({
      success: false,
      message: "JSON invalido",
    });
  }

  if (error instanceof ZodError) {
    const validationErrors = error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));

    logRequestError(error, request, {
      statusCode: 400,
      category: "VALIDATION",
      details: validationErrors,
    });

    return response.status(400).json({
      success: false,
      message: "Erro de validação",
      errors: validationErrors,
    });
  }

  if (error instanceof multer.MulterError) {
    logRequestError(error, request, {
      statusCode: 400,
      category: "UPLOAD",
      details: {
        code: error.code,
        field: error.field,
      },
    });

    return response.status(400).json({
      success: false,
      message:
        error.code === "LIMIT_FILE_SIZE"
          ? "Arquivo excede o tamanho maximo permitido"
          : "Upload invalido",
    });
  }

  if (error instanceof AppError) {
    logRequestError(error, request, {
      statusCode: error.statusCode,
      category: "APP_ERROR",
    });

    return response.status(error.statusCode).json({
      success: false,
      message:
        error.statusCode >= 500 ? "Erro interno do servidor" : error.message,
    });
  }

  if (error.name.startsWith("Prisma")) {
    logRequestError(error, request, {
      statusCode: 500,
      category: "DATABASE",
    });
    return response.status(500).json({
      success: false,
      message: "Erro interno do servidor",
    });
  }

  if (error.message) {
    const statusCode = getStatusCode(error.message);

    logRequestError(error, request, {
      statusCode,
      category: statusCode >= 500 ? "UNEXPECTED" : "REQUEST",
    });

    return response.status(statusCode).json({
      success: false,
      message: statusCode === 500 ? "Erro interno do servidor" : error.message,
    });
  }

  logRequestError(error, request, {
    statusCode: 500,
    category: "UNKNOWN",
  });

  return response.status(500).json({
    success: false,
    message: "Erro interno do servidor",
  });
}
