-- CreateTable
CREATE TABLE "service_request_images" (
    "id" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "serviceRequestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_request_images_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "service_request_images" ADD CONSTRAINT "service_request_images_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
