-- Allow the same category name in different departments while preserving
-- uniqueness inside each department.
BEGIN;

DROP INDEX "ServiceCategory_municipalityId_normalizedName_key";

CREATE UNIQUE INDEX "ServiceCategory_departmentId_normalizedName_key"
ON "ServiceCategory"("departmentId", "normalizedName");

COMMIT;
