-- Additive only (audit v4 N10): LocalListing.imageLocked — a listing pinned
-- to its category holding image. Existing rows default false = not locked.
-- No other column or table changes.
-- Do not apply until a Neon snapshot branch is taken
-- (pre-v4-b02-profile-gate-20261204). The app code selects this column in
-- the Local feed and the listing detail loader, so apply BEFORE the
-- n10-image-lock code deploys — the same column-first order as B2/C2.
ALTER TABLE "LocalListing" ADD COLUMN IF NOT EXISTS "imageLocked" BOOLEAN NOT NULL DEFAULT false;
