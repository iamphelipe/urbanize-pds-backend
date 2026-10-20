/*
  Warnings:

  - You are about to drop the column `imageUrl` on the `service_request_completions` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "service_request_completions" DROP COLUMN "imageUrl";

-- CreateTable
CREATE TABLE "service_request_completion_images" (
    "id" TEXT NOT NULL,
    "completionId" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_request_completion_images_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "service_request_completion_images" ADD CONSTRAINT "service_request_completion_images_completionId_fkey" FOREIGN KEY ("completionId") REFERENCES "service_request_completions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
