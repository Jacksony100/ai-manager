-- Development-brief DOCX workflow (spec: brief_docx_workflow §1, §5.1).
--
-- Written to be IDEMPOTENT (safe to re-run): IF NOT EXISTS on tables/columns/
-- indexes, duplicate_object-safe foreign keys. No DROP TABLE.

-- ---------------------------------------------------------------------------
-- BriefTemplate
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "BriefTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "fileUrl" TEXT NOT NULL,
    "filePath" TEXT,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BriefTemplate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "BriefTemplate_isActive_createdAt_idx" ON "BriefTemplate"("isActive", "createdAt");

-- ---------------------------------------------------------------------------
-- BriefRequest
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "BriefRequest" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "leadId" TEXT,
    "templateId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'not_sent',
    "sentAt" TIMESTAMP(3),
    "uploadedAt" TIMESTAMP(3),
    "parsedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "originalFileUrl" TEXT,
    "originalFilePath" TEXT,
    "originalFileName" TEXT,
    "originalMimeType" TEXT,
    "parsedText" TEXT,
    "parsedJson" JSONB,
    "generatedDocMarkdown" TEXT,
    "missingFieldsJson" JSONB,
    "riskFlagsJson" JSONB,
    "confidence" DOUBLE PRECISION,
    "urgencyLevel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BriefRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "BriefRequest_conversationId_idx" ON "BriefRequest"("conversationId");
CREATE INDEX IF NOT EXISTS "BriefRequest_leadId_idx" ON "BriefRequest"("leadId");
CREATE INDEX IF NOT EXISTS "BriefRequest_status_createdAt_idx" ON "BriefRequest"("status", "createdAt");

-- ---------------------------------------------------------------------------
-- Foreign keys (duplicate_object-safe)
-- ---------------------------------------------------------------------------
DO $$ BEGIN ALTER TABLE "BriefRequest" ADD CONSTRAINT "BriefRequest_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "BriefRequest" ADD CONSTRAINT "BriefRequest_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "BriefTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
