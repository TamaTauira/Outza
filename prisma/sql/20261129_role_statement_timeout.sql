-- Server-side statement_timeout for the application role.
--
-- Why: the app's statement guards (withStatementTimeout in lib/db-guard.ts)
-- are Promise races. A query that loses the race is abandoned by the client
-- but keeps running in the database, holding a backend on the shared
-- 0.25 CU compute while later work queues behind it — the pile-up half of
-- the 2026-11-29 saturation failures. A server-side cap kills those orphan
-- statements at 30s: above the largest client statement budget in the
-- codebase (the totals warm's 25s, TOTALS_WARM_STATEMENT_TIMEOUT_MS in
-- lib/seo-server.ts) so it never pre-empts a statement a caller is still
-- legitimately waiting on, and ~10x sooner than the 300s platform kill.
--
-- Why a role default: the app connects through Neon's PgBouncer in
-- transaction mode, where a statement_timeout cannot be set per pooled
-- session. A bare URL parameter is discarded by Prisma; the same value
-- inside the URL `options` parameter is forwarded in the startup packet
-- and PgBouncer refuses the login ("unsupported startup parameter in
-- options"); a session SET does not survive transaction pooling and leaks
-- to other clients. A role default is applied by Postgres when each server
-- connection starts, so every pooled backend carries it — Neon documents
-- the role level as the workaround for session settings on pooled
-- connections. (lib/db-url.ts strips both URL forms defensively.)
--
-- Scope, stated plainly: both application clients (interactive and job)
-- authenticate as this one role, so the cap covers page-serving sessions
-- too. Every designed statement budget on the web side is 15s or less, so
-- the cap can only fire on a statement that has already outlived every
-- client guard. Console sessions connect as the same role and inherit the
-- default as well — before any long maintenance statement (a large index
-- build, a backfill), begin the session with:
--   SET statement_timeout = 0;
-- A session SET on a direct connection overrides the role default.
--
-- Run in the Neon console on the production branch, as the application
-- role, after taking the usual snapshot branch. Safe to re-run. The cap
-- takes effect on new connections; pooled backends pick it up as they
-- recycle.

-- 1. Confirm the console session is the application role (compare with the
--    user in DATABASE_URL) and see any existing per-role setting:
SELECT current_user, rolconfig FROM pg_roles WHERE rolname = current_user;

-- 2. Set the cap:
ALTER ROLE CURRENT_USER SET statement_timeout = '30s';

-- 3. Verify:
SELECT current_user, rolconfig FROM pg_roles WHERE rolname = current_user;

-- Rollback:
-- ALTER ROLE CURRENT_USER RESET statement_timeout;
