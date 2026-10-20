-- CreateTable
CREATE TABLE "service_request_histories" (
    "id" TEXT NOT NULL,
    "serviceRequestId" TEXT NOT NULL,
    "oldStatus" "ServiceRequestStatus",
    "newStatus" "ServiceRequestStatus" NOT NULL,
    "changedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_request_histories_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "service_request_histories" ADD CONSTRAINT "service_request_histories_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_histories" ADD CONSTRAINT "service_request_histories_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
