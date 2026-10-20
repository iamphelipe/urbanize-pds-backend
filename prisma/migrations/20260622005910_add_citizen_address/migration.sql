-- CreateTable
CREATE TABLE "CitizenAddress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT,
    "street" TEXT NOT NULL,
    "number" TEXT,
    "noNumber" BOOLEAN NOT NULL DEFAULT false,
    "complement" TEXT,
    "noComplement" BOOLEAN NOT NULL DEFAULT false,
    "district" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "zipCode" TEXT,
    "latitude" DECIMAL(65,30),
    "longitude" DECIMAL(65,30),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CitizenAddress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CitizenAddress_userId_key" ON "CitizenAddress"("userId");

-- CreateIndex
CREATE INDEX "CitizenAddress_city_idx" ON "CitizenAddress"("city");

-- CreateIndex
CREATE INDEX "CitizenAddress_district_idx" ON "CitizenAddress"("district");

-- CreateIndex
CREATE INDEX "CitizenAddress_state_idx" ON "CitizenAddress"("state");

-- AddForeignKey
ALTER TABLE "CitizenAddress" ADD CONSTRAINT "CitizenAddress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
