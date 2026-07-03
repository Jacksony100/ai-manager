-- Per-lead rolling memory (opt-in via LEAD_MEMORY_ENABLED).
ALTER TABLE "Lead" ADD COLUMN "memorySummary" TEXT;
ALTER TABLE "Lead" ADD COLUMN "memoryUpdatedAt" TIMESTAMP(3);
ALTER TABLE "Lead" ADD COLUMN "memoryMsgCount" INTEGER NOT NULL DEFAULT 0;
