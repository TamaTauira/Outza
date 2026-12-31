-- Aux tables formerly created lazily by app code (F-13 stage 2,
-- probe-only retirement, 31 Dec 2026).
--
-- The app modules lib/guest-upload-token.ts, lib/upload-rate-limit.ts
-- and lib/job-watermark.ts no longer run DDL at runtime; they probe
-- for these objects and throw loudly if one is missing, so the
-- runtime database role needs no DDL rights.
--
-- SAFE TO RUN BEFORE MERGE, and safe to re-run at any time: every
-- statement is CREATE/ALTER ... IF NOT EXISTS, nothing is dropped,
-- deleted, truncated or rewritten, and existing rows are untouched.
-- Running it against production ahead of the probe-only code proves
-- the inventory the probes will check; running it after is a no-op.
--
-- Run order for a fresh database (each file idempotent):
--   1. prisma/sql/20261104_job_watermark.sql
--        JobWatermark base table + cursor columns (also creates the
--        Event updatedAt index concurrently — that file's header
--        explains the direct-connection requirement)
--   2. prisma/sql/20261124_ops.sql
--        OpsDecision / OpsSetting / OpsDigestItem / OpsDigestToken
--        + indexes, including the OpsDigestItem_open_target unique
--        index
--   3. prisma/sql/20261124_source_health.sql
--        SourceHealthState
--   4. this file (20261231_ensure_aux_tables.sql)
--        GuestImageUploadToken + UploadRateLimit, JobWatermark
--        cursor/sweepId columns
-- This file is also standalone-safe if run alone or out of order:
-- it creates JobWatermark (base shape) if missing before altering
-- it, so it never fails on a fresh database. It deliberately does
-- not repeat the ops/source-health tables from steps 2-3.
--
-- Run in the Neon console as the database owner, after taking a
-- snapshot.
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

-- Standalone guard: on a database where 20261104 has not run yet,
-- create the base table first so the alters below cannot fail.
-- Shape mirrors 20261104_job_watermark.sql plus the later columns.
CREATE TABLE IF NOT EXISTS "JobWatermark" (
  "job" TEXT NOT NULL,
  "cursorAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cursorPage" INTEGER NOT NULL DEFAULT 0,
  "cursorPageSize" INTEGER NOT NULL DEFAULT 0,
  "sweepId" TEXT NOT NULL DEFAULT '',
  CONSTRAINT "JobWatermark_pkey" PRIMARY KEY ("job")
);

ALTER TABLE "JobWatermark" ADD COLUMN IF NOT EXISTS "cursorPage" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "JobWatermark" ADD COLUMN IF NOT EXISTS "cursorPageSize" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "JobWatermark" ADD COLUMN IF NOT EXISTS "sweepId" TEXT NOT NULL DEFAULT '';
