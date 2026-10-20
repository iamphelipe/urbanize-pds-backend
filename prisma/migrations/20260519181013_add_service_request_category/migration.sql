-- CreateEnum
CREATE TYPE "ServiceRequestCategory" AS ENUM ('LIGHTING', 'WATER_LEAK', 'ROAD_DAMAGE', 'GARBAGE', 'TREE_PRUNING', 'OTHER');

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "category" "ServiceRequestCategory" NOT NULL DEFAULT 'OTHER';
