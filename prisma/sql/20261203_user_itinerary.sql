-- Per-account itinerary (B10 / R-40). Additive only: one new table.
-- The Itinerary was device-local storage that emptied its guest list on
-- sign-out; it now lives on the account, one row per person holding the
-- client's stop list as JSON — the UserCollection pattern (E2E-38).
-- Apply before deploying the app version that reads this table (the API
-- answers "not available" until it exists, so order is not critical).

CREATE TABLE IF NOT EXISTS "UserItinerary" (
  "userId" TEXT NOT NULL,
  "items" JSONB NOT NULL DEFAULT '[]',
  "label" TEXT,
  "tombstones" JSONB NOT NULL DEFAULT '{}',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserItinerary_pkey" PRIMARY KEY ("userId")
);

DO $$ BEGIN
  ALTER TABLE "UserItinerary"
    ADD CONSTRAINT "UserItinerary_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
