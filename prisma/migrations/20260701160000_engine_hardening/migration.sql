-- Engine hardening (spec: CLAUDE_CODE_BACKEND_PERFECT_ENGINE):
--  * P0.2 DB-level inbound dedupe key on ConversationMessage
--  * P0.5 "superseded" DelayedJobStatus for stale-job guard
--  * P0.8 PaymentIntent outbox (idempotence key persisted before external call)
--  * P1.6 Memory v1: MemoryDocument / MemoryChunk

-- P0.5: new job status. Safe on PG12+; the value is only used by later transactions.
ALTER TYPE "DelayedJobStatus" ADD VALUE IF NOT EXISTS 'superseded';

-- P0.2: inbound dedupe key (nullable — only inbound Telegram messages set it).
ALTER TABLE "ConversationMessage" ADD COLUMN "inboundDedupKey" TEXT;
CREATE UNIQUE INDEX "ConversationMessage_inboundDedupKey_key" ON "ConversationMessage"("inboundDedupKey");

-- P0.8: payment outbox.
CREATE TABLE "PaymentIntent" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "offerId" TEXT,
    "productCode" TEXT NOT NULL,
    "idempotenceKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'created',
    "yookassaPaymentId" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentIntent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentIntent_idempotenceKey_key" ON "PaymentIntent"("idempotenceKey");
CREATE INDEX "PaymentIntent_leadId_productCode_status_idx" ON "PaymentIntent"("leadId", "productCode", "status");
-- Partial unique index: at most one OPEN ('created') intent per lead+product, so
-- two concurrent payment jobs cannot mint two real YooKassa payments.
CREATE UNIQUE INDEX "PaymentIntent_open_lead_product_key" ON "PaymentIntent"("leadId", "productCode") WHERE "status" = 'created';

-- P1.6: universal memory layer.
CREATE TABLE "MemoryDocument" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourcePath" TEXT NOT NULL DEFAULT '',
    "namespace" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "tags" TEXT[],
    "metadata" JSONB,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemoryDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MemoryDocument_source_sourcePath_namespace_key" ON "MemoryDocument"("source", "sourcePath", "namespace");
CREATE INDEX "MemoryDocument_namespace_idx" ON "MemoryDocument"("namespace");
CREATE INDEX "MemoryDocument_contentHash_idx" ON "MemoryDocument"("contentHash");

CREATE TABLE "MemoryChunk" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "chunkIndex" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "embedding" DOUBLE PRECISION[],
    "embeddingModel" TEXT,
    "tokenCount" INTEGER,
    "quality" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "tags" TEXT[],
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemoryChunk_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MemoryChunk_documentId_chunkIndex_key" ON "MemoryChunk"("documentId", "chunkIndex");
CREATE INDEX "MemoryChunk_namespace_idx" ON "MemoryChunk"("namespace");
CREATE INDEX "MemoryChunk_textHash_idx" ON "MemoryChunk"("textHash");

ALTER TABLE "MemoryChunk" ADD CONSTRAINT "MemoryChunk_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MemoryDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
