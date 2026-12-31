-- Aux tables formerly created lazily by app code (F-13 stage 2,
-- probe-only retirement, 31 Dec 2026).
--
-- The app modules lib/guest-upload-token.ts, lib/upload-rate-limit.ts
-- and lib/job-watermark.ts no longer run DDL at runtime; they probe
-- for these objects and throw loudly if one is missing, so the
-- runtime database role needs no DDL rights. The tables already
-- exist in production (the retired lazy-DDL code created them), so
-- running this file there is a no-op that proves the inventory.
--
-- Already covered elsewhere, deliberately NOT repeated here:
--   OpsDecision / OpsSetting / OpsDigestItem / OpsDigestToken + indexes
--     -> prisma/sql/20261124_ops.sql
--   SourceHealthState -> prisma/sql/20261124_source_health.sql
--   JobWatermark base table + cursorPage / cursorPageSize
--     -> prisma/sql/20261104_job_watermark.sql
-- The JobWatermark column alters below repeat the cursor columns
-- alongside sweepId so this one file brings any JobWatermark up to
-- the shape lib/job-watermark.ts probes for.
--
-- Run in the Neon console as the database owner, after taking a
-- snapshot. Idempotent: safe to re-run.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/sql/20261231_ensure_aux_tables.sql

CREATE TABLE IF NOT EXISTS "GuestImageUploadToken" (
  "tokenHash" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "listingId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GuestImageUploadToken_pkey" PRIMARY KEY ("tokenHash")
);

CREATE TABLE IF NOT EXISTS "UploadRateLimit" (
  "key" TEXT NOT NULL,
  "windowStart" TIMESTAMP(3) NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UploadRateLimit_pkey" PRIMARY KEY ("key")
);

ALTER TABLE "JobWatermark" ADD COLUMN IF NOT EXISTS "cursorPage" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "JobWatermark" ADD COLUMN IF NOT EXISTS "cursorPageSize" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "JobWatermark" ADD COLUMN IF NOT EXISTS "sweepId" TEXT NOT NULL DEFAULT '';
