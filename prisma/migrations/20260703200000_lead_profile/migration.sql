-- Lead Profile / Client Dossier (roadmap §2).
--
-- Written to be IDEMPOTENT (safe to re-run): ADD COLUMN IF NOT EXISTS, no DROP.
-- A single nullable JSONB column holds the cumulative, confidence-merged profile
-- (client / project / sales / conversation). No new table, no data backfill.

ALTER TABLE "Lead" ADD COLUMN IF NOT EXISTS "profileJson" JSONB;
