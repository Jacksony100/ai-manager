-- Services / товарки catalog, estimates, transfer/SBP receipts, AI-manager &
-- payment settings, message templates, message-status ("two checks") and the
-- explicit dialog stage (spec: claude_code_ai_manager_services_payments).
--
-- Written to be IDEMPOTENT (safe to re-run): guarded enum creation, IF NOT
-- EXISTS on tables/columns/indexes, duplicate_object-safe foreign keys.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
DO $$ BEGIN CREATE TYPE "MessageStatus" AS ENUM ('sending', 'sent', 'delivered', 'read', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "DialogStage" AS ENUM ('greeting', 'qualification', 'needs_analysis', 'service_recommendation', 'brief_collection', 'estimate_draft', 'payment_offer', 'payment_method_selection', 'payment_pending', 'receipt_review', 'handoff', 'follow_up'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ServicePriceType" AS ENUM ('free', 'fixed', 'from', 'range', 'custom'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "EstimateStatus" AS ENUM ('draft', 'sent', 'accepted', 'rejected', 'paid', 'cancelled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "ReceiptStatus" AS ENUM ('uploaded', 'analyzing', 'needs_review', 'approved', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "PaymentMethod" AS ENUM ('yookassa', 'bank_transfer', 'sbp_transfer', 'manual_invoice'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- Additive columns on existing tables
-- ---------------------------------------------------------------------------
ALTER TABLE "ConversationMessage" ADD COLUMN IF NOT EXISTS "status" "MessageStatus";
ALTER TABLE "ConversationMessage" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMP(3);
ALTER TABLE "ConversationMessage" ADD COLUMN IF NOT EXISTS "readAt" TIMESTAMP(3);

ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "stage" "DialogStage" NOT NULL DEFAULT 'greeting';
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "paymentMethod" "PaymentMethod";
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "adminReadAt" TIMESTAMP(3);
ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "clientReadAt" TIMESTAMP(3);

-- ---------------------------------------------------------------------------
-- ServiceCategory
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "ServiceCategory" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "emoji" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceCategory_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ServiceCategory_slug_key" ON "ServiceCategory"("slug");
CREATE INDEX IF NOT EXISTS "ServiceCategory_isActive_sortOrder_idx" ON "ServiceCategory"("isActive", "sortOrder");

-- ---------------------------------------------------------------------------
-- ServiceProduct
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "ServiceProduct" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "categoryId" TEXT,
    "shortDescription" TEXT NOT NULL DEFAULT '',
    "fullDescription" TEXT,
    "targetNiches" TEXT[],
    "tags" TEXT[],
    "priceType" "ServicePriceType" NOT NULL DEFAULT 'from',
    "priceFrom" INTEGER,
    "priceTo" INTEGER,
    "fixedPrice" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'RUB',
    "isAuditFree" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "included" TEXT[],
    "notIncluded" TEXT[],
    "deliverables" TEXT[],
    "requirements" TEXT[],
    "timelineText" TEXT,
    "durationDaysFrom" INTEGER,
    "durationDaysTo" INTEGER,
    "briefQuestions" JSONB,
    "upsellServiceIds" TEXT[],
    "faq" JSONB,
    "paymentEnabled" BOOLEAN NOT NULL DEFAULT true,
    "allowYooKassa" BOOLEAN NOT NULL DEFAULT true,
    "allowBankTransfer" BOOLEAN NOT NULL DEFAULT true,
    "allowSbpTransfer" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceProduct_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ServiceProduct_slug_key" ON "ServiceProduct"("slug");
CREATE INDEX IF NOT EXISTS "ServiceProduct_isActive_archivedAt_sortOrder_idx" ON "ServiceProduct"("isActive", "archivedAt", "sortOrder");
CREATE INDEX IF NOT EXISTS "ServiceProduct_categoryId_idx" ON "ServiceProduct"("categoryId");
CREATE INDEX IF NOT EXISTS "ServiceProduct_isFeatured_idx" ON "ServiceProduct"("isFeatured");

-- ---------------------------------------------------------------------------
-- Estimate + EstimateLine
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "Estimate" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "customerName" TEXT,
    "customerContact" TEXT,
    "status" "EstimateStatus" NOT NULL DEFAULT 'draft',
    "totalFrom" INTEGER NOT NULL DEFAULT 0,
    "totalTo" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'RUB',
    "notes" TEXT,
    "validUntil" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'ai',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Estimate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Estimate_leadId_idx" ON "Estimate"("leadId");
CREATE INDEX IF NOT EXISTS "Estimate_status_createdAt_idx" ON "Estimate"("status", "createdAt");

CREATE TABLE IF NOT EXISTS "EstimateLine" (
    "id" TEXT NOT NULL,
    "estimateId" TEXT NOT NULL,
    "serviceId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "priceFrom" INTEGER NOT NULL DEFAULT 0,
    "priceTo" INTEGER,
    "fixedPrice" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "EstimateLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EstimateLine_estimateId_idx" ON "EstimateLine"("estimateId");

-- ---------------------------------------------------------------------------
-- PaymentReceipt
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "PaymentReceipt" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "paymentId" TEXT,
    "estimateId" TEXT,
    "conversationId" TEXT,
    "fileUrl" TEXT NOT NULL,
    "filePath" TEXT,
    "mimeType" TEXT,
    "fileSize" INTEGER,
    "status" "ReceiptStatus" NOT NULL DEFAULT 'uploaded',
    "amountDetected" INTEGER,
    "recipientDetected" TEXT,
    "bankDetected" TEXT,
    "operationDate" TIMESTAMP(3),
    "transactionRef" TEXT,
    "operationStatus" TEXT,
    "confidence" DOUBLE PRECISION,
    "matchesAmount" BOOLEAN,
    "matchesRecipient" BOOLEAN,
    "expectedAmount" INTEGER,
    "analysisJson" JSONB,
    "adminComment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PaymentReceipt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PaymentReceipt_status_createdAt_idx" ON "PaymentReceipt"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "PaymentReceipt_leadId_idx" ON "PaymentReceipt"("leadId");

-- ---------------------------------------------------------------------------
-- AppSetting + MessageTemplate
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "AppSetting" (
    "key" TEXT NOT NULL,
    "valueJson" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

CREATE TABLE IF NOT EXISTS "MessageTemplate" (
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MessageTemplate_pkey" PRIMARY KEY ("key")
);
CREATE INDEX IF NOT EXISTS "MessageTemplate_isActive_sortOrder_idx" ON "MessageTemplate"("isActive", "sortOrder");

-- ---------------------------------------------------------------------------
-- Foreign keys (duplicate_object-safe)
-- ---------------------------------------------------------------------------
DO $$ BEGIN ALTER TABLE "ServiceProduct" ADD CONSTRAINT "ServiceProduct_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Estimate" ADD CONSTRAINT "Estimate_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "EstimateLine" ADD CONSTRAINT "EstimateLine_estimateId_fkey" FOREIGN KEY ("estimateId") REFERENCES "Estimate"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "EstimateLine" ADD CONSTRAINT "EstimateLine_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "ServiceProduct"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "PaymentReceipt" ADD CONSTRAINT "PaymentReceipt_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
