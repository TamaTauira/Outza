-- Local listing reports. Additive only: one new table mirroring "EventReport",
-- so a report on a VibePeep Local listing gets the same record, dedupe and
-- moderation path as a report on an event page.
-- Apply before deploying the app version that writes this table.
-- Rollback: DROP TABLE "LocalListingReport";

CREATE TABLE IF NOT EXISTS "LocalListingReport" (
  "id" TEXT NOT NULL,
  "listingId" TEXT NOT NULL,
  "userId" TEXT,
  "reason" TEXT NOT NULL,
  "details" TEXT,
  "email" TEXT,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3),
  CONSTRAINT "LocalListingReport_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LocalListingReport_status_createdAt_idx" ON "LocalListingReport"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "LocalListingReport_listingId_idx" ON "LocalListingReport"("listingId");
CREATE INDEX IF NOT EXISTS "LocalListingReport_listingId_status_idx" ON "LocalListingReport"("listingId", "status");

DO $$ BEGIN
  ALTER TABLE "LocalListingReport"
    ADD CONSTRAINT "LocalListingReport_listingId_fkey"
    FOREIGN KEY ("listingId") REFERENCES "LocalListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "LocalListingReport"
    ADD CONSTRAINT "LocalListingReport_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
