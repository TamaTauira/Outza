-- Online attendance on Event (E2E-35). Additive only: one new column.
-- Ingest has always computed an online verdict for a listing (schema.org
-- eventAttendanceMode, a source's online flag, an "Online" venue label)
-- but never persisted it, so an online event kept rendering the physical
-- venue its record also carries -- an online event showing the
-- organiser's studio on its Saved card. The app now stores the verdict
-- on the record, and display prefers the existing "Online" label.
-- Apply BEFORE deploying the app version that reads or writes this
-- column: the regenerated Prisma client names it in the board
-- select, the event detail's related-rows select and its
-- include-based main query, the ingest writer's row select, and
-- the venue-recovery pass's select, so the column must exist
-- first. Existing rows default to false and are re-derived by
-- the hourly source refresh and the venue-coordinate recovery pass.

ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "isOnline" BOOLEAN NOT NULL DEFAULT false;
