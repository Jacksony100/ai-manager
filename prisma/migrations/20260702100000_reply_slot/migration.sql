-- Stale-reply hardening (round-2 review fix): atomic monotonic send-claim.
-- The outbound worker advances this to the newest reply's generatedAt via a
-- conditional updateMany, so an older reply can never be delivered after a
-- newer one even when two jobs for the same chat are active concurrently.
ALTER TABLE "Lead" ADD COLUMN "lastOutboundGeneratedAt" TIMESTAMP(3);
