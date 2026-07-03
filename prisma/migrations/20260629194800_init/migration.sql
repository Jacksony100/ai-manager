-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('new', 'qualifying', 'brief_in_progress', 'brief_ready', 'offer_ready', 'payment_sent', 'paid', 'human_needed', 'human_takeover', 'rejected', 'blocked');

-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('user', 'assistant', 'admin', 'system');

-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('proposed', 'payment_created', 'paid', 'canceled', 'human_needed');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('pending', 'waiting_for_capture', 'succeeded', 'canceled', 'failed');

-- CreateEnum
CREATE TYPE "DelayedJobStatus" AS ENUM ('scheduled', 'canceled', 'sent', 'skipped', 'failed');

-- CreateEnum
CREATE TYPE "HumanApprovalStatus" AS ENUM ('pending', 'approved', 'rejected');

-- CreateTable
CREATE TABLE "AccountConnection" (
    "id" TEXT NOT NULL,
    "businessConnectionId" TEXT NOT NULL,
    "telegramUserId" TEXT,
    "userChatId" TEXT,
    "username" TEXT,
    "canReply" BOOLEAN NOT NULL DEFAULT false,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "autopilotEnabled" BOOLEAN NOT NULL DEFAULT true,
    "rights" JSONB,
    "rawJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL,
    "telegramChatId" TEXT NOT NULL,
    "telegramUserId" TEXT,
    "businessConnectionId" TEXT,
    "username" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "status" "LeadStatus" NOT NULL DEFAULT 'new',
    "source" TEXT NOT NULL DEFAULT 'telegram_business',
    "lastIntent" TEXT,
    "lastUserMessageAt" TIMESTAMP(3),
    "lastAssistantAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationMessage" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "role" "MessageRole" NOT NULL,
    "text" TEXT NOT NULL,
    "intent" TEXT,
    "telegramMessageId" INTEGER,
    "chatId" TEXT,
    "businessConnectionId" TEXT,
    "rawJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Brief" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "niche" TEXT,
    "task" TEXT,
    "websiteOrSocials" TEXT,
    "references" TEXT,
    "problem" TEXT,
    "desiredResult" TEXT,
    "timeline" TEXT,
    "budget" TEXT,
    "decisionMaker" TEXT,
    "generatedSummary" TEXT,
    "missingFields" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Brief_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Offer" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "productCode" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "amountRub" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'RUB',
    "description" TEXT NOT NULL,
    "status" "OfferStatus" NOT NULL DEFAULT 'proposed',
    "rawJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "offerId" TEXT,
    "yookassaPaymentId" TEXT,
    "amountValue" TEXT NOT NULL,
    "amountRub" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'RUB',
    "status" "PaymentStatus" NOT NULL DEFAULT 'pending',
    "confirmationUrl" TEXT,
    "rawJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DelayedJobLog" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "queueName" TEXT NOT NULL,
    "jobId" TEXT,
    "chatId" TEXT,
    "businessConnectionId" TEXT,
    "delayMs" INTEGER NOT NULL,
    "status" "DelayedJobStatus" NOT NULL DEFAULT 'scheduled',
    "scheduledFor" TIMESTAMP(3),
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DelayedJobLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HumanApproval" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "status" "HumanApprovalStatus" NOT NULL DEFAULT 'pending',
    "type" TEXT NOT NULL,
    "question" TEXT,
    "proposedResponse" TEXT,
    "adminChatId" TEXT,
    "adminMessageId" TEXT,
    "rawJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "HumanApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotEvent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "type" TEXT NOT NULL,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountConnection_businessConnectionId_key" ON "AccountConnection"("businessConnectionId");

-- CreateIndex
CREATE INDEX "AccountConnection_telegramUserId_idx" ON "AccountConnection"("telegramUserId");

-- CreateIndex
CREATE INDEX "AccountConnection_isEnabled_autopilotEnabled_idx" ON "AccountConnection"("isEnabled", "autopilotEnabled");

-- CreateIndex
CREATE INDEX "Lead_status_idx" ON "Lead"("status");

-- CreateIndex
CREATE INDEX "Lead_businessConnectionId_idx" ON "Lead"("businessConnectionId");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_telegramChatId_businessConnectionId_key" ON "Lead"("telegramChatId", "businessConnectionId");

-- CreateIndex
CREATE INDEX "ConversationMessage_leadId_createdAt_idx" ON "ConversationMessage"("leadId", "createdAt");

-- CreateIndex
CREATE INDEX "ConversationMessage_businessConnectionId_chatId_idx" ON "ConversationMessage"("businessConnectionId", "chatId");

-- CreateIndex
CREATE UNIQUE INDEX "Brief_leadId_key" ON "Brief"("leadId");

-- CreateIndex
CREATE INDEX "Offer_leadId_status_idx" ON "Offer"("leadId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_yookassaPaymentId_key" ON "Payment"("yookassaPaymentId");

-- CreateIndex
CREATE INDEX "Payment_leadId_status_idx" ON "Payment"("leadId", "status");

-- CreateIndex
CREATE INDEX "DelayedJobLog_queueName_status_idx" ON "DelayedJobLog"("queueName", "status");

-- CreateIndex
CREATE INDEX "DelayedJobLog_businessConnectionId_chatId_idx" ON "DelayedJobLog"("businessConnectionId", "chatId");

-- CreateIndex
CREATE INDEX "HumanApproval_status_createdAt_idx" ON "HumanApproval"("status", "createdAt");

-- CreateIndex
CREATE INDEX "BotEvent_type_createdAt_idx" ON "BotEvent"("type", "createdAt");

-- CreateIndex
CREATE INDEX "BotEvent_leadId_idx" ON "BotEvent"("leadId");

-- AddForeignKey
ALTER TABLE "ConversationMessage" ADD CONSTRAINT "ConversationMessage_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Brief" ADD CONSTRAINT "Brief_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DelayedJobLog" ADD CONSTRAINT "DelayedJobLog_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HumanApproval" ADD CONSTRAINT "HumanApproval_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BotEvent" ADD CONSTRAINT "BotEvent_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;
