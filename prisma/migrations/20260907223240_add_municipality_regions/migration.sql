-- CreateEnum
CREATE TYPE "MunicipalityRegionType" AS ENUM ('SEAT', 'DISTRICT', 'RURAL_AREA', 'OTHER');

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "municipalityRegionId" TEXT;

-- CreateTable
CREATE TABLE "MunicipalityRegion" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "type" "MunicipalityRegionType" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "municipalityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MunicipalityRegion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MunicipalityRegion_municipalityId_isActive_idx" ON "MunicipalityRegion"("municipalityId", "isActive");

-- CreateIndex
CREATE INDEX "MunicipalityRegion_municipalityId_type_idx" ON "MunicipalityRegion"("municipalityId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "MunicipalityRegion_municipalityId_normalizedName_key" ON "MunicipalityRegion"("municipalityId", "normalizedName");

-- CreateIndex
CREATE INDEX "ServiceRequest_municipalityRegionId_idx" ON "ServiceRequest"("municipalityRegionId");

-- AddForeignKey
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_municipalityRegionId_fkey" FOREIGN KEY ("municipalityRegionId") REFERENCES "MunicipalityRegion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MunicipalityRegion" ADD CONSTRAINT "MunicipalityRegion_municipalityId_fkey" FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id") ON DELETE CASCADE ON UPDATE CASCADE;
