-- Portfolio / cases catalog + urgent-intervention alerts
-- (spec: portfolio_cases_urgent_notifications §4, §10).
--
-- Written to be IDEMPOTENT (safe to re-run): IF NOT EXISTS on tables/columns/
-- indexes, duplicate_object-safe foreign keys.

-- ---------------------------------------------------------------------------
-- PortfolioCase
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "PortfolioCase" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'public',
    "sourceUrl" TEXT,
    "projectUrl" TEXT,
    "imageUrl" TEXT,
    "categories" TEXT[],
    "tags" TEXT[],
    "targetNiches" TEXT[],
    "services" TEXT[],
    "techStack" TEXT[],
    "whatDone" TEXT[],
    "businessValue" TEXT,
    "safeToMention" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncedAt" TIMESTAMP(3),
    "source" TEXT NOT NULL DEFAULT 'manual',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PortfolioCase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PortfolioCase_slug_key" ON "PortfolioCase"("slug");
CREATE INDEX IF NOT EXISTS "PortfolioCase_isActive_sortOrder_idx" ON "PortfolioCase"("isActive", "sortOrder");
CREATE INDEX IF NOT EXISTS "PortfolioCase_isFeatured_idx" ON "PortfolioCase"("isFeatured");
CREATE INDEX IF NOT EXISTS "PortfolioCase_status_idx" ON "PortfolioCase"("status");

-- ---------------------------------------------------------------------------
-- UrgentAlert
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "UrgentAlert" (
    "id" TEXT NOT NULL,
    "leadId" TEXT,
    "messageId" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "reason" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "clientName" TEXT,
    "messagePreview" TEXT,
    "payload" JSONB,
    "notifiedAt" TIMESTAMP(3),
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UrgentAlert_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "UrgentAlert_status_severity_createdAt_idx" ON "UrgentAlert"("status", "severity", "createdAt");
CREATE INDEX IF NOT EXISTS "UrgentAlert_leadId_idx" ON "UrgentAlert"("leadId");

-- ---------------------------------------------------------------------------
-- Foreign keys (duplicate_object-safe)
-- ---------------------------------------------------------------------------
DO $$ BEGIN ALTER TABLE "UrgentAlert" ADD CONSTRAINT "UrgentAlert_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
