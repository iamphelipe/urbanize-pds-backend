-- Keep the structural and data migration atomic.
BEGIN;

-- CreateTable
CREATE TABLE "ServiceCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "municipalityId" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceCategory_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "ServiceRequest"
ADD COLUMN "categoryId" TEXT,
ADD COLUMN "categoryName" TEXT NOT NULL DEFAULT 'Outros';

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCategory_municipalityId_normalizedName_key"
ON "ServiceCategory"("municipalityId", "normalizedName");

-- CreateIndex
CREATE INDEX "ServiceCategory_municipalityId_isActive_idx"
ON "ServiceCategory"("municipalityId", "isActive");

-- CreateIndex
CREATE INDEX "ServiceCategory_departmentId_isActive_idx"
ON "ServiceCategory"("departmentId", "isActive");

-- CreateIndex
CREATE INDEX "ServiceRequest_categoryId_idx"
ON "ServiceRequest"("categoryId");

-- Preserve the readable category on every existing request.
UPDATE "ServiceRequest"
SET "categoryName" = CASE "category"::text
    WHEN 'LIGHTING' THEN 'Iluminação pública'
    WHEN 'WATER_LEAK' THEN 'Vazamento de água'
    WHEN 'ROAD_DAMAGE' THEN 'Buraco na rua'
    WHEN 'GARBAGE' THEN 'Lixo acumulado'
    WHEN 'TREE_PRUNING' THEN 'Poda de árvore'
    ELSE 'Outros'
END;

-- Convert every existing category mapping into a dynamic category.
INSERT INTO "ServiceCategory" (
    "id",
    "name",
    "normalizedName",
    "description",
    "isActive",
    "municipalityId",
    "departmentId",
    "createdAt",
    "updatedAt"
)
SELECT
    (md5(mapping."id" || ':service-category')::uuid)::text,
    CASE mapping."category"::text
        WHEN 'LIGHTING' THEN 'Iluminação pública'
        WHEN 'WATER_LEAK' THEN 'Vazamento de água'
        WHEN 'ROAD_DAMAGE' THEN 'Buraco na rua'
        WHEN 'GARBAGE' THEN 'Lixo acumulado'
        WHEN 'TREE_PRUNING' THEN 'Poda de árvore'
        ELSE 'Outros'
    END,
    CASE mapping."category"::text
        WHEN 'LIGHTING' THEN 'iluminacao publica'
        WHEN 'WATER_LEAK' THEN 'vazamento de agua'
        WHEN 'ROAD_DAMAGE' THEN 'buraco na rua'
        WHEN 'GARBAGE' THEN 'lixo acumulado'
        WHEN 'TREE_PRUNING' THEN 'poda de arvore'
        ELSE 'outros'
    END,
    NULL,
    department."isActive",
    mapping."municipalityId",
    mapping."departmentId",
    mapping."createdAt",
    mapping."updatedAt"
FROM "CategoryDepartmentMapping" AS mapping
INNER JOIN "Department" AS department
    ON department."id" = mapping."departmentId"
WHERE mapping."category"::text <> 'OTHER';

-- Link old requests when their municipality already had a mapping.
UPDATE "ServiceRequest" AS request
SET "categoryId" = (md5(mapping."id" || ':service-category')::uuid)::text
FROM "CategoryDepartmentMapping" AS mapping
WHERE request."municipalityId" = mapping."municipalityId"
  AND request."category" = mapping."category"
  AND mapping."category"::text <> 'OTHER';

-- AddForeignKey
ALTER TABLE "ServiceCategory"
ADD CONSTRAINT "ServiceCategory_municipalityId_fkey"
FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceCategory"
ADD CONSTRAINT "ServiceCategory_departmentId_fkey"
FOREIGN KEY ("departmentId") REFERENCES "Department"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequest"
ADD CONSTRAINT "ServiceRequest_categoryId_fkey"
FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- Remove the fixed-category structure after preserving its data.
DROP INDEX IF EXISTS "ServiceRequest_category_idx";
DROP TABLE "CategoryDepartmentMapping";
ALTER TABLE "ServiceRequest" DROP COLUMN "category";
DROP TYPE "ServiceRequestCategory";

COMMIT;
