-- CreateTable
CREATE TABLE "service_request_completions" (
    "id" TEXT NOT NULL,
    "serviceRequestId" TEXT NOT NULL,
    "executorId" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_request_completions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_request_completions_serviceRequestId_key" ON "service_request_completions"("serviceRequestId");

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_request_completions" ADD CONSTRAINT "service_request_completions_executorId_fkey" FOREIGN KEY ("executorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
