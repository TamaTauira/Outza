-- F-13 / B-1 STAGE 1 (Security Hardening Phase 2, Job 13): create the
-- least-privilege RUNTIME role for the web app and grant it exactly the
-- DML the app uses today — no DDL, no ownership, no superuser, no
-- BYPASSRLS. Design: ~/workspace/security-hardening-phase1/job13-rls-design.md
-- (workspace document, not in this repo).
--
-- *** PREPARED, NOT RUN. DO NOT RUN until the stage-2 operator runbook
-- in the design doc is followed, in order: Neon snapshot FIRST, then
-- this file, then DATABASE_URL_RUNTIME set in Vercel Production, then
-- redeploy and verify. ***
--
-- WHAT THIS FILE DOES NOT DO (deliberately, stage 1):
--   * No ROW LEVEL SECURITY, no CREATE POLICY — stage 2 gets its own
--     SQL file per table family, after this role split is live.
--   * No REVOKE from the existing application/owner role, and no change
--     to it: DATABASE_URL keeps working throughout, and unsetting
--     DATABASE_URL_RUNTIME is the whole rollback.
--   * No password is stored in this repo. The operator sets the role
--     password at run time (below); the credential passes only from
--     the operator's terminal into Neon, never through git, chat, or
--     this programme.
--
-- HOW TO RUN (operator, stage 2): with psql, connected as the existing
-- owner role (the role in DATABASE_URL), against the production branch,
-- AFTER a Neon snapshot:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v runtime_password='<operator-chosen password>' -f prisma/sql/20261219_runtime_role.sql
-- or edit the \set line below before running. Do NOT run this file in
-- the Neon web SQL editor: it has no \set / \gexec support, so the
-- file stops there — that is intentional (see the fail-safe).
--
-- FAIL-SAFE: if the password variable still holds the placeholder, the
-- guard SELECT below divides by zero and, with ON_ERROR_STOP, psql
-- aborts BEFORE any role is created. Running this file verbatim can
-- therefore never create a role with a known password. The guard is
-- the second statement in the file and nothing before it changes
-- anything.
--
-- IDEMPOTENCY: safe to re-run. Role creation is existence-guarded and
-- the follow-up ALTER re-asserts the same attributes (and re-sets the
-- password to whatever the operator passes); every GRANT is naturally
-- re-runnable; the role-level statement_timeout mirrors the cap the
-- owner role already carries (prisma/sql/20261129_role_statement_timeout.sql).
--
-- KNOWN STAGE-2 PREREQUISITE (design doc, section 2.4): five modules still run
-- CREATE TABLE / CREATE INDEX IF NOT EXISTS through the app client at
-- runtime (lib/ops/ensure.ts, lib/job-watermark.ts,
-- lib/ops/source-pause.ts, lib/guest-upload-token.ts,
-- lib/upload-rate-limit.ts). Those statements need schema CREATE /
-- table ownership this role deliberately does NOT have. The tables
-- all exist in production today (created by the owner role), so the
-- grants below cover their DML; but before this role goes live the
-- ensure-DDL must be retired or converted to probe-only, or those
-- call sites will throw on a cold process. That code change is stage
-- 2's first step, NOT part of stage 1.

\set runtime_password 'REPLACE_ME__operator_sets_a_real_password_at_run_time'

-- FAIL-SAFE GUARD (see header): errors out while the placeholder stands.
SELECT 1 / (CASE WHEN :'runtime_password' = 'REPLACE_ME__operator_sets_a_real_password_at_run_time' THEN 0 ELSE 1 END) AS password_guard;

-- 1. The role: LOGIN, and every dangerous attribute explicitly off.
--    NOBYPASSRLS is what makes stage 2's RLS policies bind this role
--    too; ownership stays with the existing owner role because the
--    role is created with no CREATE on the schema and is granted no
--    ownership of any table.
SELECT format('CREATE ROLE vibepeep_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'runtime_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vibepeep_runtime') \gexec
SELECT format('ALTER ROLE vibepeep_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', :'runtime_password') \gexec

-- Same server-side statement cap the owner role carries (30s — see
-- prisma/sql/20261129_role_statement_timeout.sql for why a role
-- default is the only mechanism that survives Neon transaction
-- pooling).
ALTER ROLE vibepeep_runtime SET statement_timeout = '30s';

-- 2. Connect + schema usage. No CREATE on schema public: the runtime
--    role can never make, alter, or drop an object.
SELECT format('GRANT CONNECT ON DATABASE %I TO vibepeep_runtime', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO vibepeep_runtime;


-- 3. Table grants — Catalogue core (public listings data).
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE ON TABLE "Event" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventOccurrence" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "Venue" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "ImageAsset" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "ImageHistory" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "ImageRun" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "RefreshLog" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "SourceRecord" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "SourceHealthState" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "VerificationCheck" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventLinkHealth" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "LandingStat" TO vibepeep_runtime;

-- 3. Table grants — Identity & account (restricted — credentials, tokens, age-gating).
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "User" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "Account" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "Session" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "VerificationToken" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "AuthToken" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "TermsAcceptance" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "EmailVerificationCode" TO vibepeep_runtime;
GRANT INSERT ON TABLE "SecurityAudit" TO vibepeep_runtime;

-- 3. Table grants — User-owned engagement (per-user rows).
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, DELETE ON TABLE "SavedEvent" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "Attendance" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "EventSignal" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "EventReaction" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "LocalReaction" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "Friendship" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "PromoterFollow" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "VenueFollow" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UserCollection" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "UserItinerary" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "WatchNotice" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "TogetherPlan" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "TogetherItem" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "TogetherMember" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "TogetherVote" TO vibepeep_runtime;

-- 3. Table grants — Promoter & venue management.
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT INSERT, UPDATE ON TABLE "Organisation" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "OrganisationMembership" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "VenueManagementGrant" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "VenueClaimRequest" TO vibepeep_runtime;
GRANT INSERT ON TABLE "VenueAuditLog" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "VenueAnalyticsAggregate" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "VenueEventReport" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "VenueProfileChange" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "VenuePlacement" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventManagementGrant" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventFieldOverride" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "EventOverrideHistory" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventEditAck" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "PartnerAccount" TO vibepeep_runtime;
GRANT INSERT, DELETE ON TABLE "PartnerSource" TO vibepeep_runtime;

-- 3. Table grants — Community & local listings.
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE ON TABLE "LocalListing" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "LocalListingReport" TO vibepeep_runtime;
GRANT INSERT ON TABLE "CommunityAudit" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "CommunityCode" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "CommunityMetric" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "CommunityTemplate" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventReport" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventClaim" TO vibepeep_runtime;
GRANT SELECT ON TABLE "EventReferral" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "ShareLink" TO vibepeep_runtime;
--    Aux table with no Prisma model (lib/guest-upload-token.ts, raw SQL):
GRANT SELECT, INSERT, UPDATE ON TABLE "GuestImageUploadToken" TO vibepeep_runtime;

-- 3. Table grants — Newsletter, mail & contact.
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "NewsletterSend" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "NewsletterClick" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EventBlurb" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "MailDelivery" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "ContactMessage" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EmailSuppression" TO vibepeep_runtime;
GRANT INSERT, DELETE ON TABLE "EmailWebhookEvent" TO vibepeep_runtime;
--    "DailyBriefing": NO GRANT — no code path in the tree reads or writes this model (dormant; grant when a feature lands).

-- 3. Table grants — Commercial & sponsorships (payments dormant).
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE ON TABLE "Promotion" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "LocalAd" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "ProPass" TO vibepeep_runtime;
GRANT INSERT, UPDATE ON TABLE "InvoiceSeq" TO vibepeep_runtime;
GRANT INSERT, UPDATE ON TABLE "PlacementInventory" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "SubscriptionPlan" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "OrganiserSubscription" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "SubscriptionCharge" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "Campaign" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "Creative" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "Impression" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "ConversionEvent" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "SponsorshipLead" TO vibepeep_runtime;
GRANT INSERT, DELETE ON TABLE "PaymentEvent" TO vibepeep_runtime;
GRANT INSERT, DELETE ON TABLE "StripeWebhookEvent" TO vibepeep_runtime;
--    The invoice number sequence (lib/invoice.ts calls nextval).
GRANT USAGE ON SEQUENCE invoice_number_seq TO vibepeep_runtime;

-- 3. Table grants — Intel (crawled datasets & Google Business).
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE ON TABLE "IntelSource" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "IntelIngestJob" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "IntelDataset" TO vibepeep_runtime;
GRANT SELECT, INSERT, DELETE ON TABLE "IntelObservation" TO vibepeep_runtime;
GRANT INSERT, UPDATE ON TABLE "IntelArea" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "IntelTransportStop" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "IntelVenueGeo" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "IntelCache" TO vibepeep_runtime;
GRANT SELECT, UPDATE, DELETE ON TABLE "GoogleBusinessConnection" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "GoogleBusinessMetric" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "GoogleBusinessKeyword" TO vibepeep_runtime;
GRANT INSERT, UPDATE ON TABLE "IntelAuditLog" TO vibepeep_runtime;

-- 3. Table grants — Ops & quality queues.
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE ON TABLE "OpsDecision" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "OpsSetting" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "OpsDigestItem" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "OpsDigestToken" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "QualityAudit" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "DataQualityAlert" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "OwnerAlert" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "Suggestion" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "JobWatermark" TO vibepeep_runtime;
--    Aux table with no Prisma model (lib/upload-rate-limit.ts, raw SQL):
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "UploadRateLimit" TO vibepeep_runtime;

-- 3. Table grants — Metrics & analytics (aggregate, no PII by design).
--    Privileges are the union of the Prisma delegate + raw-SQL
--    operations found in the codebase (design doc, sections 2.2-2.3).
GRANT SELECT, INSERT, UPDATE ON TABLE "AnalyticsCounter" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "EngagementDay" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "AudienceDay" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "DiscoverySearch" TO vibepeep_runtime;
GRANT SELECT, INSERT ON TABLE "MetricEpoch" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "MarketingSpend" TO vibepeep_runtime;
GRANT SELECT, INSERT, UPDATE ON TABLE "ProductMetric" TO vibepeep_runtime;
GRANT SELECT ON TABLE "EventInsight" TO vibepeep_runtime;

-- 4. Deliberately NOT here:
--    * No ALTER DEFAULT PRIVILEGES: a future table created by the
--      owner role must arrive with NO runtime access until a grant is
--      written for it (default-deny for new tables). If stage 2 wants
--      the opposite for a specific family, it says so in that family's
--      file.
--    * No GRANT of the owner role, no role memberships, no TRUNCATE,
--      no REFERENCES, no TRIGGER: the app never issues them.
--    * The read-only ops role (vibepeep_ops_read, docs/ops.md) is
--      untouched; DATABASE_URL_READONLY keeps its own place.

-- 5. Verification (read-only; also in the runbook — run these as the
--    owner now, and the design doc's probes AS vibepeep_runtime after):
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconfig
FROM pg_roles WHERE rolname = 'vibepeep_runtime';
SELECT privilege_type, COUNT(*) AS grants
FROM information_schema.role_table_grants
WHERE grantee = 'vibepeep_runtime' GROUP BY privilege_type ORDER BY privilege_type;

-- Rollback: the role is additive. Unset DATABASE_URL_RUNTIME in
-- Vercel and redeploy (the app falls back to DATABASE_URL); leave the
-- role in place, or drop it later with:
--   DROP ROLE vibepeep_runtime;  (after REVOKE-ing nothing — it owns nothing)

