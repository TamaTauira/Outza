-- Additive only (Ruthless Audit v4, C2): when the person skipped the
-- post-join profile step ("Make it yours") for good. Existing rows
-- default NULL = not skipped. No other column or table changes.
-- Do not apply until a Neon snapshot branch is taken (the coordinator
-- handles the snapshot at landing). The app code that reads and
-- writes this column is failure-tolerant: until this SQL is applied,
-- the dismissal route answers persisted:false and the card falls back
-- to a device-local dismissal, so apply order is not critical.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "profileGateDismissedAt" TIMESTAMP(3);
