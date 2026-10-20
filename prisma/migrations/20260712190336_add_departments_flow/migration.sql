-- CreateEnum
CREATE TYPE "ServiceRequestPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ServiceRequestStatus" ADD VALUE 'FORWARDED_TO_DEPARTMENT';
ALTER TYPE "ServiceRequestStatus" ADD VALUE 'ASSIGNED_TO_EXECUTOR';
ALTER TYPE "ServiceRequestStatus" ADD VALUE 'WAITING_DEPARTMENT_VALIDATION';
ALTER TYPE "ServiceRequestStatus" ADD VALUE 'RETURNED';

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'DEPARTMENT_MANAGER';

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "completedValidatedAt" TIMESTAMP(3),
ADD COLUMN     "completedValidatedById" TEXT,
ADD COLUMN     "departmentId" TEXT,
ADD COLUMN     "forwardedAt" TIMESTAMP(3),
ADD COLUMN     "forwardedById" TEXT,
ADD COLUMN     "priority" "ServiceRequestPriority" NOT NULL DEFAULT 'NORMAL',
ADD COLUMN     "returnedReason" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "departmentId" TEXT;

-- CreateTable
CREATE TABLE "Department" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "municipalityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryDepartmentMapping" (
    "id" TEXT NOT NULL,
    "municipalityId" TEXT NOT NULL,
    "category" "ServiceRequestCategory" NOT NULL,
    "departmentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CategoryDepartmentMapping_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Department_municipalityId_isActive_idx" ON "Department"("municipalityId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Department_municipalityId_name_key" ON "Department"("municipalityId", "name");

-- CreateIndex
CREATE INDEX "CategoryDepartmentMapping_departmentId_idx" ON "CategoryDepartmentMapping"("departmentId");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryDepartmentMapping_municipalityId_category_key" ON "CategoryDepartmentMapping"("municipalityId", "category");

-- CreateIndex
CREATE INDEX "ServiceRequest_departmentId_idx" ON "ServiceRequest"("departmentId");

-- CreateIndex
CREATE INDEX "ServiceRequest_forwardedById_idx" ON "ServiceRequest"("forwardedById");

-- CreateIndex
CREATE INDEX "ServiceRequest_completedValidatedById_idx" ON "ServiceRequest"("completedValidatedById");

-- CreateIndex
CREATE INDEX "User_departmentId_idx" ON "User"("departmentId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_forwardedById_fkey" FOREIGN KEY ("forwardedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_completedValidatedById_fkey" FOREIGN KEY ("completedValidatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_municipalityId_fkey" FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryDepartmentMapping" ADD CONSTRAINT "CategoryDepartmentMapping_municipalityId_fkey" FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryDepartmentMapping" ADD CONSTRAINT "CategoryDepartmentMapping_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE CASCADE ON UPDATE CASCADE;
