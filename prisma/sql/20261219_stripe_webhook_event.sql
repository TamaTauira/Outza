-- F-09 (Security Hardening Phase 2, Job 10 / B-3): Stripe webhook
-- event-id dedupe table, mirroring EmailWebhookEvent (the Resend
-- webhook's dedupe store). The Stripe route claims the event id in
-- this table before running any handler; a duplicate delivery is
-- answered 200 without re-running activation.
--
-- LAUNCH GATE — prepared, NOT run: this file must be applied to
-- production BEFORE any Stripe keys are set. If keys were set with
-- the table missing, the dedupe claim would throw a non-P2002 error
-- -> the webhook answers 500 -> no processing (fail-closed, no
-- double-activation; payments stay dormant until then anyway, since
-- STRIPE_SECRET_KEY is absent in production today).
--
-- Physical naming follows the schema's convention exactly: no @@map
-- anywhere in prisma/schema.prisma, so the table name is the model
-- name and the columns are the field names, quoted as Prisma emits
-- them. Safe to re-run.

CREATE TABLE IF NOT EXISTS "StripeWebhookEvent" (
  "id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StripeWebhookEvent_pkey" PRIMARY KEY ("id")
);
