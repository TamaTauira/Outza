-- Per-account collections (E2E-38). Additive only: one new table.
-- Collections were device-local storage shared by every account on the
-- browser; signed-in collections now live on the account, one row per
-- collection holding the client's event snapshots as JSON.
-- Apply before deploying the app version that reads this table (the API
-- answers "not available" until it exists, so order is not critical).

CREATE TABLE IF NOT EXISTS "UserCollection" (
  "userId" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "events" JSONB NOT NULL DEFAULT '[]',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UserCollection_pkey" PRIMARY KEY ("userId", "id")
);
CREATE INDEX IF NOT EXISTS "UserCollection_userId_idx" ON "UserCollection"("userId");

DO $$ BEGIN
  ALTER TABLE "UserCollection"
    ADD CONSTRAINT "UserCollection_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
