-- CreateEnum
CREATE TYPE "SupportTicketScope" AS ENUM ('PLATFORM', 'MUNICIPAL_SERVICE');

-- CreateEnum
CREATE TYPE "SupportTicketCategory" AS ENUM ('ACCOUNT_ACCESS', 'ACCOUNT_DATA', 'TECHNICAL_ERROR', 'SERVICE_REQUEST_DELAY', 'SERVICE_REQUEST_EXECUTION', 'SERVICE_REQUEST_RESULT', 'MUNICIPAL_GENERAL', 'OTHER');

-- CreateEnum
CREATE TYPE "SupportTicketStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'WAITING_CITIZEN', 'RESOLVED', 'CLOSED', 'CANCELED');

-- CreateEnum
CREATE TYPE "SupportTicketOwnerType" AS ENUM ('ADMIN', 'MUNICIPALITY', 'DEPARTMENT');

-- CreateEnum
CREATE TYPE "SupportMessageVisibility" AS ENUM ('PUBLIC', 'INTERNAL');

-- CreateEnum
CREATE TYPE "SupportMessageType" AS ENUM ('USER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "SupportTicketEventType" AS ENUM ('CREATED', 'CLAIMED', 'STATUS_CHANGED', 'TRANSFERRED');

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "scope" "SupportTicketScope" NOT NULL,
    "category" "SupportTicketCategory" NOT NULL,
    "status" "SupportTicketStatus" NOT NULL DEFAULT 'NEW',
    "ownerType" "SupportTicketOwnerType" NOT NULL,
    "citizenId" TEXT,
    "municipalityId" TEXT,
    "departmentId" TEXT,
    "serviceRequestId" TEXT,
    "assignedToId" TEXT,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_messages" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "senderId" TEXT,
    "content" TEXT NOT NULL,
    "visibility" "SupportMessageVisibility" NOT NULL DEFAULT 'PUBLIC',
    "type" "SupportMessageType" NOT NULL DEFAULT 'USER',
    "senderRole" "UserRole",
    "senderLabel" TEXT,
    "clientMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_transfers" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "fromOwnerType" "SupportTicketOwnerType" NOT NULL,
    "fromDepartmentId" TEXT,
    "toOwnerType" "SupportTicketOwnerType" NOT NULL,
    "toDepartmentId" TEXT,
    "reason" TEXT NOT NULL,
    "transferredById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_read_receipts" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_ticket_read_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_events" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "type" "SupportTicketEventType" NOT NULL,
    "fromStatus" "SupportTicketStatus",
    "toStatus" "SupportTicketStatus",
    "metadata" JSONB,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_protocol_key" ON "support_tickets"("protocol");
CREATE INDEX "support_tickets_citizenId_updatedAt_idx" ON "support_tickets"("citizenId", "updatedAt");
CREATE INDEX "support_tickets_ownerType_status_updatedAt_idx" ON "support_tickets"("ownerType", "status", "updatedAt");
CREATE INDEX "support_tickets_municipalityId_status_updatedAt_idx" ON "support_tickets"("municipalityId", "status", "updatedAt");
CREATE INDEX "support_tickets_departmentId_status_updatedAt_idx" ON "support_tickets"("departmentId", "status", "updatedAt");
CREATE INDEX "support_tickets_serviceRequestId_idx" ON "support_tickets"("serviceRequestId");
CREATE INDEX "support_tickets_assignedToId_idx" ON "support_tickets"("assignedToId");
CREATE UNIQUE INDEX "support_messages_senderId_clientMessageId_key" ON "support_messages"("senderId", "clientMessageId");
CREATE INDEX "support_messages_ticketId_createdAt_idx" ON "support_messages"("ticketId", "createdAt");
CREATE INDEX "support_ticket_transfers_ticketId_createdAt_idx" ON "support_ticket_transfers"("ticketId", "createdAt");
CREATE INDEX "support_ticket_transfers_transferredById_idx" ON "support_ticket_transfers"("transferredById");
CREATE UNIQUE INDEX "support_ticket_read_receipts_ticketId_userId_key" ON "support_ticket_read_receipts"("ticketId", "userId");
CREATE INDEX "support_ticket_read_receipts_userId_updatedAt_idx" ON "support_ticket_read_receipts"("userId", "updatedAt");
CREATE INDEX "support_ticket_events_ticketId_createdAt_idx" ON "support_ticket_events"("ticketId", "createdAt");
CREATE INDEX "support_ticket_events_actorId_idx" ON "support_ticket_events"("actorId");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_citizenId_fkey" FOREIGN KEY ("citizenId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_municipalityId_fkey" FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_serviceRequestId_fkey" FOREIGN KEY ("serviceRequestId") REFERENCES "ServiceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_ticket_transfers" ADD CONSTRAINT "support_ticket_transfers_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_ticket_transfers" ADD CONSTRAINT "support_ticket_transfers_transferredById_fkey" FOREIGN KEY ("transferredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "support_ticket_read_receipts" ADD CONSTRAINT "support_ticket_read_receipts_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_ticket_read_receipts" ADD CONSTRAINT "support_ticket_read_receipts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_ticket_events" ADD CONSTRAINT "support_ticket_events_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "support_ticket_events" ADD CONSTRAINT "support_ticket_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddCheckConstraint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_owner_scope_check" CHECK (
  ("ownerType" = 'ADMIN' AND "departmentId" IS NULL)
  OR
  ("ownerType" = 'MUNICIPALITY' AND "scope" = 'MUNICIPAL_SERVICE' AND "municipalityId" IS NOT NULL AND "departmentId" IS NULL)
  OR
  ("ownerType" = 'DEPARTMENT' AND "scope" = 'MUNICIPAL_SERVICE' AND "municipalityId" IS NOT NULL AND "departmentId" IS NOT NULL)
);

ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_category_scope_check" CHECK (
  ("scope" = 'PLATFORM' AND "category" IN ('ACCOUNT_ACCESS', 'ACCOUNT_DATA', 'TECHNICAL_ERROR', 'OTHER'))
  OR
  ("scope" = 'MUNICIPAL_SERVICE' AND "category" IN ('SERVICE_REQUEST_DELAY', 'SERVICE_REQUEST_EXECUTION', 'SERVICE_REQUEST_RESULT', 'MUNICIPAL_GENERAL', 'OTHER'))
);

ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_sender_snapshot_check" CHECK (
  ("type" = 'SYSTEM' AND "senderId" IS NULL AND "senderRole" IS NULL)
  OR
  ("type" = 'USER' AND "senderRole" IS NOT NULL AND "senderLabel" IS NOT NULL)
);
