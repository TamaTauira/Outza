-- Event link health. Additive only: one new table holding the outbound-link
-- ledger for lib/link-health.ts (one row per event the pass has checked).
-- The pass no-ops until this table exists, so the app version is safe to
-- deploy first; apply this before expecting the pass to run (Neon snapshot
-- branch first, per the standing production-DB rule).
-- Rollback: DROP TABLE "EventLinkHealth";

CREATE TABLE IF NOT EXISTS "EventLinkHealth" (
  "eventId" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL,
  "misses" INTEGER NOT NULL DEFAULT 0,
  "retiredAt" TIMESTAMP(3),
  CONSTRAINT "EventLinkHealth_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX IF NOT EXISTS "EventLinkHealth_checkedAt_idx" ON "EventLinkHealth"("checkedAt");

DO $$ BEGIN
  ALTER TABLE "EventLinkHealth"
    ADD CONSTRAINT "EventLinkHealth_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
