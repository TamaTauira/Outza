-- Additive only (FB2 / H6): when the person dismissed the confirm-email banner.
-- Existing rows default NULL = not dismissed. No other column or table changes.
-- Do not apply until a Neon snapshot branch is taken
-- (pre-audit-v2-highs-fb2-20261203). The app code that reads and writes this
-- column is failure-tolerant: until this SQL is applied, the dismissal route
-- answers persisted:false and the banner behaves exactly as before
-- (device-local dismissal only), so apply order is not critical.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailBannerDismissedAt" TIMESTAMP(3);
