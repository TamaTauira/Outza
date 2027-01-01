-- Materialised judgement flags (saturation fault, 1 Jan 2027):
--   "Event"."heldBackByTitle"       -- the 499-arm held-back title
--                                     predicate (497 ILIKE + 2 equals)
--   "LocalListing"."heldBackByTitle" -- same predicate, local listings
--   "Event"."statusSqlHidden"       -- the cancelled-status SQL judgement
--                                     (131 letter-variant ILIKE arms
--                                     + 2405 rescue spellings)
-- GENERATED from HELD_BACK_TITLE_ARMS (lib/community-shared.ts) and
-- lib/status-judgement.ts by scripts/generate-held-back-trigger.ts --
-- do not hand-edit. Regenerate with exactly:
--   npx tsx --tsconfig tsconfig.test.json scripts/generate-held-back-trigger.ts
-- (tsx is a devDependency; the tsconfig flag resolves the @/ aliases
-- community-shared imports.) lib/held-back-flag.test.ts pins this
-- file to the generator in CI. That pin proves repo consistency
-- only -- it cannot prove production runs this SQL; the verify
-- block at the end is the production proof.
--
-- Every string literal below is an E'...' escape literal, pure
-- ASCII (backslash doubled; tab/CR/LF/FF as \t \r \n \f; VT as
-- \u000B -- Postgres has no \v escape; all other non-ASCII as
-- \uXXXX), so a console paste cannot mangle an arm and
-- standard_conforming_strings does not matter.
--
-- ================= EXECUTION PROTOCOL (read first) =================
-- 1. Snapshot first (Neon branch/snapshot), record its id.
-- 2. MERGE IS DEPLOY, AND MERGE IS GATED ON THIS FILE: run this
--    SQL and record the verify block's output -- mismatch counts
--    MUST be 0 -- BEFORE merging the flag-reading code. Code
--    before SQL is not a leak, it is an OUTAGE: the regenerated
--    Prisma client selects/filters the flag columns on Event and
--    LocalListing reads, so every public surface errors (P2022,
--    column does not exist). SQL-first is safe indefinitely:
--    old code never references the columns, inserts omit them,
--    the triggers maintain them.
-- 3. Run statements SEPARATELY, in order, each its own statement
--    (psql with ON_ERROR_STOP, or console one statement at a
--    time). NEVER wrap this file -- or any part of it -- in
--    BEGIN..COMMIT: wrapping holds the ALTER's ACCESS EXCLUSIVE
--    lock through the backfill (total Event/LocalListing outage)
--    and makes the backfill procedures' COMMIT illegal.
-- 4. DDL lock protocol: SET lock_timeout = '5s' is issued before
--    the ALTERs and CREATE TRIGGERs below. ADD COLUMN with a
--    constant default is metadata-only (PG11+, no table rewrite)
--    but still takes ACCESS EXCLUSIVE, and CREATE TRIGGER takes
--    SHARE ROW EXCLUSIVE; on a saturated database a waiting DDL
--    statement queues every new read/write behind it (lock-queue
--    fairness). If a DDL statement fails with a lock timeout,
--    WAIT and RETRY that statement -- never raise lock_timeout
--    to queue through, and never proceed to the next statement
--    until it succeeds.
-- 5. Backfill: CALL each procedure as its own statement, never
--    inside BEGIN..COMMIT (its per-batch COMMIT is the point:
--    2,000 rows per transaction bounds row locks, WAL and the
--    xmin horizon, and a failure loses only the in-flight batch).
--    Before the CALLs, in the same session:
--      SET statement_timeout = '0';
--      SET lock_timeout = '5s';
--    (The app role's 30s statement_timeout would otherwise kill
--    the CALL statement as a whole; the procedure additionally
--    sets session statement_timeout='60s' / lock_timeout='5s'
--    via set_config(..., false) at start and restores the prior
--    session values at the end.) After the CALLs:
--      RESET statement_timeout;
--      RESET lock_timeout;
--    Each batch RAISEs a NOTICE with the last cursor id. To
--    resume after an interruption, CALL again with that id:
--      CALL backfill_event_flags('<last cursor id from NOTICE>');
--    Re-running from '' is always safe (idempotent: setting a
--    flag to itself fires its trigger, which recomputes it from
--    title/status). If your console wraps every statement in a
--    transaction and COMMIT inside the procedure errors, fall
--    back to manual batches -- repeat these two statements,
--    feeding each batch's last id into the next, until the
--    cursor query returns no rows:
--      SELECT "id" FROM "Event" WHERE "id" > '<cursor>'
--        ORDER BY "id" LIMIT 2000;  -- note the last id returned
--      UPDATE "Event"
--        SET "heldBackByTitle" = "heldBackByTitle",
--            "statusSqlHidden" = "statusSqlHidden"
--        WHERE "id" > '<cursor>' AND "id" <= '<last id above>';
--    (Same shape for "LocalListing" with only "heldBackByTitle".)
--    Set statement_timeout='60s' and lock_timeout='5s' for the
--    manual batches too.
-- 6. Verify block (end of file): held/total counts, trigger
--    list, column shapes, function-definition hashes to record,
--    and equivalence mismatch counts (old arm predicate vs flag)
--    for both tables and both judgements. Every mismatch count
--    MUST return 0; anything else -- or a verify statement
--    timing out -- means DO NOT MERGE. Re-run the backfill from
--    '' and re-verify; if it still mismatches, stop and diagnose
--    (executed bytes differ from this file, or a trigger is
--    missing/disabled).
--
-- Schema-only rebuild warning (RED M4): prisma/schema.prisma
-- declares these columns but Prisma cannot express the triggers.
-- A fresh database built from the schema alone (db push, new
-- branch, disaster rebuild) gets the columns default-false with
-- NO trigger and NO backfill -- every held/cancelled row public
-- on SQL-filtered surfaces, JS shaping the only defence, nothing
-- failing loudly. Any such rebuild MUST run this file (and its
-- verify block) before serving traffic.
--
-- Arm-change procedure (future judgement changes): edit the arm
-- lists, regenerate this file, snapshot, re-run it, re-verify
-- mismatch = 0, and only then merge. WARNING: re-running swaps
-- the trigger function immediately (CREATE OR REPLACE FUNCTION)
-- and DROP/CREATE TRIGGER opens a brief no-trigger window per
-- table, then the backfill flips rows progressively -- while
-- flag-reading code is live, newly-held rows stay visible until
-- the backfill cursor reaches them, and a backfill failure
-- leaves function-new/flags-old with no marker. Prefer running
-- the SQL before merging the arm change (old code ignores the
-- flags, so the progressive flip is invisible), exactly like
-- the first rollout.
--
-- Rollback: revert the code FIRST (the arm predicates return;
-- saturation cost returns with them), then optionally drop
-- triggers, functions, procedures and columns -- under the same
-- lock protocol as step 4 (SET lock_timeout='5s', retry on
-- timeout, never queue); keeping the columns/triggers is
-- harmless except the per-title/status-write trigger cost.
-- Restoring the pre-SQL snapshot instead is NOT a clean
-- rollback: it loses every write made since the snapshot.
-- ===================================================================

-- Step 1: columns (metadata-only adds; lock protocol above).
SET lock_timeout = '5s';
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "heldBackByTitle" boolean NOT NULL DEFAULT false;
ALTER TABLE "Event" ADD COLUMN IF NOT EXISTS "statusSqlHidden" boolean NOT NULL DEFAULT false;
ALTER TABLE "LocalListing" ADD COLUMN IF NOT EXISTS "heldBackByTitle" boolean NOT NULL DEFAULT false;
RESET lock_timeout;

-- Step 2: trigger functions (the arm predicates, verbatim).
CREATE OR REPLACE FUNCTION held_back_title_flag() RETURNS trigger AS $fn$
BEGIN
  NEW."heldBackByTitle" := (
      NEW."title" ILIKE E'test %' OR
      NEW."title" ILIKE E'qa test %' OR
      NEW."title" ILIKE E'test\t%' OR
      NEW."title" ILIKE E'qa\ttest\t%' OR
      NEW."title" ILIKE E'test\\_%' OR
      NEW."title" ILIKE E'qa\\_test\\_%' OR
      NEW."title" ILIKE E'test-%' OR
      NEW."title" ILIKE E'qa-test-%' OR
      NEW."title" ILIKE E'test:%' OR
      NEW."title" ILIKE E'qa:test:%' OR
      NEW."title" ILIKE E'test.%' OR
      NEW."title" ILIKE E'qa.test.%' OR
      NEW."title" ILIKE E'test|%' OR
      NEW."title" ILIKE E'qa|test|%' OR
      NEW."title" ILIKE E'test/%' OR
      NEW."title" ILIKE E'qa/test/%' OR
      NEW."title" ILIKE E'test(%' OR
      NEW."title" ILIKE E'qa(test(%' OR
      NEW."title" ILIKE E'test)%' OR
      NEW."title" ILIKE E'qa)test)%' OR
      NEW."title" ILIKE E'test\u00A0%' OR
      NEW."title" ILIKE E'qa\u00A0test\u00A0%' OR
      NEW."title" ILIKE E'test\u2014%' OR
      NEW."title" ILIKE E'qa\u2014test\u2014%' OR
      NEW."title" ILIKE E'test\u2013%' OR
      NEW."title" ILIKE E'qa\u2013test\u2013%' OR
      NEW."title" ILIKE E'test  %' OR
      NEW."title" ILIKE E'qa  test  %' OR
      NEW."title" ILIKE E'test - %' OR
      NEW."title" ILIKE E'qa - test - %' OR
      NEW."title" ILIKE E'qa test %' OR
      NEW."title" ILIKE E'qa test\t%' OR
      NEW."title" ILIKE E'qa test\\_%' OR
      NEW."title" ILIKE E'qa test-%' OR
      NEW."title" ILIKE E'qa test:%' OR
      NEW."title" ILIKE E'qa test.%' OR
      NEW."title" ILIKE E'qa test|%' OR
      NEW."title" ILIKE E'qa test/%' OR
      NEW."title" ILIKE E'qa test(%' OR
      NEW."title" ILIKE E'qa test)%' OR
      NEW."title" ILIKE E'qa test\u00A0%' OR
      NEW."title" ILIKE E'qa test\u2014%' OR
      NEW."title" ILIKE E'qa test\u2013%' OR
      NEW."title" ILIKE E'qa test  %' OR
      NEW."title" ILIKE E'qa test - %' OR
      NEW."title" ILIKE E'qa test \u2014%' OR
      NEW."title" ILIKE E'qa test \u2013%' OR
      NEW."title" ILIKE E'test \u2014%' OR
      NEW."title" ILIKE E'test \u2013%' OR
      NEW."title" ILIKE E' test %' OR
      NEW."title" ILIKE E' qa test%' OR
      NEW."title" ILIKE E'  test %' OR
      NEW."title" ILIKE E'  qa test%' OR
      NEW."title" ILIKE E'\ttest %' OR
      NEW."title" ILIKE E'\tqa test%' OR
      NEW."title" ILIKE E'\u00A0test %' OR
      NEW."title" ILIKE E'\u00A0qa test%' OR
      lower(NEW."title") = lower(E'test') OR
      lower(NEW."title") = lower(E'qa test') OR
      NEW."title" ILIKE E'%[qa %' OR
      NEW."title" ILIKE E'%[qa\t%' OR
      NEW."title" ILIKE E'%[qa\n%' OR
      NEW."title" ILIKE E'%[qa\r%' OR
      NEW."title" ILIKE E'%[qa\\_%' OR
      NEW."title" ILIKE E'%[qa-%' OR
      NEW."title" ILIKE E'%[qa:%' OR
      NEW."title" ILIKE E'%[qa.%' OR
      NEW."title" ILIKE E'%[qa|%' OR
      NEW."title" ILIKE E'%[qa/%' OR
      NEW."title" ILIKE E'%[qa\\\\%' OR
      NEW."title" ILIKE E'%[qa(%' OR
      NEW."title" ILIKE E'%[qa)%' OR
      NEW."title" ILIKE E'%[qa]%' OR
      NEW."title" ILIKE E'%[qa,%' OR
      NEW."title" ILIKE E'%[qa;%' OR
      NEW."title" ILIKE E'%[qa!%' OR
      NEW."title" ILIKE E'%[qa?%' OR
      NEW."title" ILIKE E'%[qa\u00A0%' OR
      NEW."title" ILIKE E'%[qa\u2014%' OR
      NEW."title" ILIKE E'%[qa\u2013%' OR
      NEW."title" ILIKE E'%[qa\u200B%' OR
      NEW."title" ILIKE E'%[qa' OR
      NEW."title" ILIKE E'%[qagig%' OR
      NEW."title" ILIKE E'%[qaevent%' OR
      NEW."title" ILIKE E'%[qashow%' OR
      NEW."title" ILIKE E'%[qanight%' OR
      NEW."title" ILIKE E'%[qalisting%' OR
      NEW."title" ILIKE E'%[ qa]%' OR
      NEW."title" ILIKE E'%[ qa %' OR
      NEW."title" ILIKE E'%[ qa-%' OR
      NEW."title" ILIKE E'%[ qa:%' OR
      NEW."title" ILIKE E'%\uFF3B\uFF51\uFF41\uFF3D%' OR
      NEW."title" ILIKE E'%\uFF3B\uFF51\uFF41\u3000%' OR
      NEW."title" ILIKE E'%[test %' OR
      NEW."title" ILIKE E'%[test\t%' OR
      NEW."title" ILIKE E'%[test\n%' OR
      NEW."title" ILIKE E'%[test\r%' OR
      NEW."title" ILIKE E'%[test\\_%' OR
      NEW."title" ILIKE E'%[test-%' OR
      NEW."title" ILIKE E'%[test:%' OR
      NEW."title" ILIKE E'%[test.%' OR
      NEW."title" ILIKE E'%[test|%' OR
      NEW."title" ILIKE E'%[test/%' OR
      NEW."title" ILIKE E'%[test\\\\%' OR
      NEW."title" ILIKE E'%[test(%' OR
      NEW."title" ILIKE E'%[test)%' OR
      NEW."title" ILIKE E'%[test]%' OR
      NEW."title" ILIKE E'%[test,%' OR
      NEW."title" ILIKE E'%[test;%' OR
      NEW."title" ILIKE E'%[test!%' OR
      NEW."title" ILIKE E'%[test?%' OR
      NEW."title" ILIKE E'%[test\u00A0%' OR
      NEW."title" ILIKE E'%[test\u2014%' OR
      NEW."title" ILIKE E'%[test\u2013%' OR
      NEW."title" ILIKE E'%[test\u200B%' OR
      NEW."title" ILIKE E'%[test' OR
      NEW."title" ILIKE E'%[testgig%' OR
      NEW."title" ILIKE E'%[testevent%' OR
      NEW."title" ILIKE E'%[testshow%' OR
      NEW."title" ILIKE E'%[testnight%' OR
      NEW."title" ILIKE E'%[testlisting%' OR
      NEW."title" ILIKE E'%[ test]%' OR
      NEW."title" ILIKE E'%[ test %' OR
      NEW."title" ILIKE E'%[ test-%' OR
      NEW."title" ILIKE E'%[ test:%' OR
      NEW."title" ILIKE E'%\uFF3B\uFF54\uFF45\uFF53\uFF54\uFF3D%' OR
      NEW."title" ILIKE E'%\uFF3B\uFF54\uFF45\uFF53\uFF54\u3000%' OR
      NEW."title" ILIKE E'%[test0%' OR
      NEW."title" ILIKE E'%[test1%' OR
      NEW."title" ILIKE E'%[test2%' OR
      NEW."title" ILIKE E'%[test3%' OR
      NEW."title" ILIKE E'%[test4%' OR
      NEW."title" ILIKE E'%[test5%' OR
      NEW."title" ILIKE E'%[test6%' OR
      NEW."title" ILIKE E'%[test7%' OR
      NEW."title" ILIKE E'%[test8%' OR
      NEW."title" ILIKE E'%[test9%' OR
      NEW."title" ILIKE E'%[te\u034Fst%' OR
      NEW."title" ILIKE E'%[model pending%' OR
      NEW."title" ILIKE E'%[model\tpending%' OR
      NEW."title" ILIKE E'%[model-pending%' OR
      NEW."title" ILIKE E'%[model\\_pending%' OR
      NEW."title" ILIKE E'%[model.pending%' OR
      NEW."title" ILIKE E'%[model|pending%' OR
      NEW."title" ILIKE E'%[model/pending%' OR
      NEW."title" ILIKE E'%[model\\\\pending%' OR
      NEW."title" ILIKE E'%[model:pending%' OR
      NEW."title" ILIKE E'%[model;pending%' OR
      NEW."title" ILIKE E'%[model\u00A0pending%' OR
      NEW."title" ILIKE E'%[model\u200Bpending%' OR
      NEW."title" ILIKE E'%[model  pending%' OR
      NEW."title" ILIKE E'%[model - pending%' OR
      NEW."title" ILIKE E'%[model--pending%' OR
      NEW."title" ILIKE E'%[model\t pending%' OR
      NEW."title" ILIKE E'%[model \tpending%' OR
      NEW."title" ILIKE E'%[model\u00A0 pending%' OR
      NEW."title" ILIKE E'%[model \u00A0pending%' OR
      NEW."title" ILIKE E'%[model- pending%' OR
      NEW."title" ILIKE E'%[model -pending%' OR
      NEW."title" ILIKE E'%[model \\_ pending%' OR
      NEW."title" ILIKE E'%[model\\_\\_pending%' OR
      NEW."title" ILIKE E'%[model..pending%' OR
      NEW."title" ILIKE E'%[model::pending%' OR
      NEW."title" ILIKE E'%[model||pending%' OR
      NEW."title" ILIKE E'%[model//pending%' OR
      NEW."title" ILIKE E'%[model\\\\\\\\pending%' OR
      NEW."title" ILIKE E'%[model\u200B pending%' OR
      NEW."title" ILIKE E'%[model \u200Bpending%' OR
      NEW."title" ILIKE E'%[model  -  pending%' OR
      NEW."title" ILIKE E'%[model -  pending%' OR
      NEW."title" ILIKE E'%[model  - pending%' OR
      NEW."title" ILIKE E'%[modelpending%' OR
      NEW."title" ILIKE E'%[ model pending%' OR
      NEW."title" ILIKE E'%\uFF3B\uFF4D\uFF4F\uFF44\uFF45\uFF4C\u3000\uFF50\uFF45\uFF4E\uFF44\uFF49\uFF4E\uFF47%' OR
      NEW."title" ILIKE E'%[model p\u200Bending%' OR
      NEW."title" ILIKE E'%[model pe\u200Bnding%' OR
      NEW."title" ILIKE E'%[model pen\u200Bding%' OR
      NEW."title" ILIKE E'%[model pend\u200Bing%' OR
      NEW."title" ILIKE E'%[model pendi\u200Bng%' OR
      NEW."title" ILIKE E'%[model pendin\u200Bg%' OR
      NEW."title" ILIKE E'%[m\u200Bodel pending%' OR
      NEW."title" ILIKE E'%[mo\u200Bdel pending%' OR
      NEW."title" ILIKE E'%[mod\u200Bel pending%' OR
      NEW."title" ILIKE E'%[mode\u200Bl pending%' OR
      NEW."title" ILIKE E'%[model pen\u034Fding%' OR
      NEW."title" ILIKE E'%[model unconfirmed%' OR
      NEW."title" ILIKE E'%[model\tunconfirmed%' OR
      NEW."title" ILIKE E'%[model-unconfirmed%' OR
      NEW."title" ILIKE E'%[model\\_unconfirmed%' OR
      NEW."title" ILIKE E'%[model.unconfirmed%' OR
      NEW."title" ILIKE E'%[model|unconfirmed%' OR
      NEW."title" ILIKE E'%[model/unconfirmed%' OR
      NEW."title" ILIKE E'%[model\\\\unconfirmed%' OR
      NEW."title" ILIKE E'%[model:unconfirmed%' OR
      NEW."title" ILIKE E'%[model;unconfirmed%' OR
      NEW."title" ILIKE E'%[model\u00A0unconfirmed%' OR
      NEW."title" ILIKE E'%[model\u200Bunconfirmed%' OR
      NEW."title" ILIKE E'%[model  unconfirmed%' OR
      NEW."title" ILIKE E'%[model - unconfirmed%' OR
      NEW."title" ILIKE E'%[model--unconfirmed%' OR
      NEW."title" ILIKE E'%[model\t unconfirmed%' OR
      NEW."title" ILIKE E'%[model \tunconfirmed%' OR
      NEW."title" ILIKE E'%[model\u00A0 unconfirmed%' OR
      NEW."title" ILIKE E'%[model \u00A0unconfirmed%' OR
      NEW."title" ILIKE E'%[model- unconfirmed%' OR
      NEW."title" ILIKE E'%[model -unconfirmed%' OR
      NEW."title" ILIKE E'%[model \\_ unconfirmed%' OR
      NEW."title" ILIKE E'%[model\\_\\_unconfirmed%' OR
      NEW."title" ILIKE E'%[model..unconfirmed%' OR
      NEW."title" ILIKE E'%[model::unconfirmed%' OR
      NEW."title" ILIKE E'%[model||unconfirmed%' OR
      NEW."title" ILIKE E'%[model//unconfirmed%' OR
      NEW."title" ILIKE E'%[model\\\\\\\\unconfirmed%' OR
      NEW."title" ILIKE E'%[model\u200B unconfirmed%' OR
      NEW."title" ILIKE E'%[model \u200Bunconfirmed%' OR
      NEW."title" ILIKE E'%[model  -  unconfirmed%' OR
      NEW."title" ILIKE E'%[model -  unconfirmed%' OR
      NEW."title" ILIKE E'%[model  - unconfirmed%' OR
      NEW."title" ILIKE E'%[modelunconfirmed%' OR
      NEW."title" ILIKE E'%[ model unconfirmed%' OR
      NEW."title" ILIKE E'%\uFF3B\uFF4D\uFF4F\uFF44\uFF45\uFF4C\u3000\uFF55\uFF4E\uFF43\uFF4F\uFF4E\uFF46\uFF49\uFF52\uFF4D\uFF45\uFF44%' OR
      NEW."title" ILIKE E'%[model u\u200Bnconfirmed%' OR
      NEW."title" ILIKE E'%[model un\u200Bconfirmed%' OR
      NEW."title" ILIKE E'%[model unc\u200Bonfirmed%' OR
      NEW."title" ILIKE E'%[model unco\u200Bnfirmed%' OR
      NEW."title" ILIKE E'%[model uncon\u200Bfirmed%' OR
      NEW."title" ILIKE E'%[model unconf\u200Birmed%' OR
      NEW."title" ILIKE E'%[model unconfi\u200Brmed%' OR
      NEW."title" ILIKE E'%[model unconfir\u200Bmed%' OR
      NEW."title" ILIKE E'%[model unconfirm\u200Bed%' OR
      NEW."title" ILIKE E'%[model unconfirme\u200Bd%' OR
      NEW."title" ILIKE E'%[m\u200Bodel unconfirmed%' OR
      NEW."title" ILIKE E'%[mo\u200Bdel unconfirmed%' OR
      NEW."title" ILIKE E'%[mod\u200Bel unconfirmed%' OR
      NEW."title" ILIKE E'%[mode\u200Bl unconfirmed%' OR
      NEW."title" ILIKE E'qa rerun%' OR
      NEW."title" ILIKE E'% qa rerun%' OR
      NEW."title" ILIKE E'q a rerun%' OR
      NEW."title" ILIKE E'qa\u200Brerun%' OR
      NEW."title" ILIKE E'qa lifecycle%' OR
      NEW."title" ILIKE E'% qa lifecycle%' OR
      NEW."title" ILIKE E'q a lifecycle%' OR
      NEW."title" ILIKE E'qa\u200Blifecycle%' OR
      NEW."title" ILIKE E'qa fixture%' OR
      NEW."title" ILIKE E'% qa fixture%' OR
      NEW."title" ILIKE E'q a fixture%' OR
      NEW."title" ILIKE E'qa\u200Bfixture%' OR
      NEW."title" ILIKE E'qa regression%' OR
      NEW."title" ILIKE E'% qa regression%' OR
      NEW."title" ILIKE E'q a regression%' OR
      NEW."title" ILIKE E'qa\u200Bregression%' OR
      NEW."title" ILIKE E'qa e2e%' OR
      NEW."title" ILIKE E'% qa e2e%' OR
      NEW."title" ILIKE E'q a e2e%' OR
      NEW."title" ILIKE E'qa\u200Be2e%' OR
      NEW."title" ILIKE E'qa seeded%' OR
      NEW."title" ILIKE E'% qa seeded%' OR
      NEW."title" ILIKE E'q a seeded%' OR
      NEW."title" ILIKE E'qa\u200Bseeded%' OR
      NEW."title" ILIKE E'qa edited%' OR
      NEW."title" ILIKE E'% qa edited%' OR
      NEW."title" ILIKE E'q a edited%' OR
      NEW."title" ILIKE E'qa\u200Bedited%' OR
      NEW."title" ILIKE E'qa c2l%' OR
      NEW."title" ILIKE E'% qa c2l%' OR
      NEW."title" ILIKE E'q a c2l%' OR
      NEW."title" ILIKE E'qa\u200Bc2l%' OR
      NEW."title" ILIKE E'qa smoke-test%' OR
      NEW."title" ILIKE E'% qa smoke-test%' OR
      NEW."title" ILIKE E'q a smoke-test%' OR
      NEW."title" ILIKE E'qa\u200Bsmoke-test%' OR
      NEW."title" ILIKE E'qa test-run%' OR
      NEW."title" ILIKE E'% qa test-run%' OR
      NEW."title" ILIKE E'q a test-run%' OR
      NEW."title" ILIKE E'qa\u200Btest-run%' OR
      NEW."title" ILIKE E'qa verification-run%' OR
      NEW."title" ILIKE E'% qa verification-run%' OR
      NEW."title" ILIKE E'q a verification-run%' OR
      NEW."title" ILIKE E'qa\u200Bverification-run%' OR
      NEW."title" ILIKE E'qa smoke%' OR
      NEW."title" ILIKE E'% qa smoke%' OR
      NEW."title" ILIKE E'q a smoke%' OR
      NEW."title" ILIKE E'qa\u200Bsmoke%' OR
      NEW."title" ILIKE E'qa dummy%' OR
      NEW."title" ILIKE E'% qa dummy%' OR
      NEW."title" ILIKE E'q a dummy%' OR
      NEW."title" ILIKE E'qa\u200Bdummy%' OR
      NEW."title" ILIKE E'qa placeholder%' OR
      NEW."title" ILIKE E'% qa placeholder%' OR
      NEW."title" ILIKE E'q a placeholder%' OR
      NEW."title" ILIKE E'qa\u200Bplaceholder%' OR
      NEW."title" ILIKE E'qa automation%' OR
      NEW."title" ILIKE E'% qa automation%' OR
      NEW."title" ILIKE E'q a automation%' OR
      NEW."title" ILIKE E'qa\u200Bautomation%' OR
      NEW."title" ILIKE E'qa uat%' OR
      NEW."title" ILIKE E'% qa uat%' OR
      NEW."title" ILIKE E'q a uat%' OR
      NEW."title" ILIKE E'qa\u200Buat%' OR
      NEW."title" ILIKE E'qa sandbox%' OR
      NEW."title" ILIKE E'% qa sandbox%' OR
      NEW."title" ILIKE E'q a sandbox%' OR
      NEW."title" ILIKE E'qa\u200Bsandbox%' OR
      NEW."title" ILIKE E'qa internal%' OR
      NEW."title" ILIKE E'% qa internal%' OR
      NEW."title" ILIKE E'q a internal%' OR
      NEW."title" ILIKE E'qa\u200Binternal%' OR
      NEW."title" ILIKE E'qa playwright%' OR
      NEW."title" ILIKE E'% qa playwright%' OR
      NEW."title" ILIKE E'q a playwright%' OR
      NEW."title" ILIKE E'qa\u200Bplaywright%' OR
      NEW."title" ILIKE E'qa staging%' OR
      NEW."title" ILIKE E'% qa staging%' OR
      NEW."title" ILIKE E'q a staging%' OR
      NEW."title" ILIKE E'qa\u200Bstaging%' OR
      NEW."title" ILIKE E'qa temp %' OR
      NEW."title" ILIKE E'qa temp-%' OR
      NEW."title" ILIKE E'qa temps %' OR
      NEW."title" ILIKE E'% qa temp %' OR
      NEW."title" ILIKE E'q a temp %' OR
      NEW."title" ILIKE E'qa\u200Btemp %' OR
      NEW."title" ILIKE E'qa delete %' OR
      NEW."title" ILIKE E'qa delete-%' OR
      NEW."title" ILIKE E'qa deletes %' OR
      NEW."title" ILIKE E'% qa delete %' OR
      NEW."title" ILIKE E'q a delete %' OR
      NEW."title" ILIKE E'qa\u200Bdelete %' OR
      NEW."title" ILIKE E'qa sample %' OR
      NEW."title" ILIKE E'qa sample-%' OR
      NEW."title" ILIKE E'qa samples %' OR
      NEW."title" ILIKE E'% qa sample %' OR
      NEW."title" ILIKE E'q a sample %' OR
      NEW."title" ILIKE E'qa\u200Bsample %' OR
      NEW."title" ILIKE E'%test test%' OR
      NEW."title" ILIKE E'%test\ttest%' OR
      NEW."title" ILIKE E'%test-test%' OR
      NEW."title" ILIKE E'%test\\_test%' OR
      NEW."title" ILIKE E'%test.test%' OR
      NEW."title" ILIKE E'%test|test%' OR
      NEW."title" ILIKE E'%test/test%' OR
      NEW."title" ILIKE E'%test\\\\test%' OR
      NEW."title" ILIKE E'%test:test%' OR
      NEW."title" ILIKE E'%test;test%' OR
      NEW."title" ILIKE E'%test\u00A0test%' OR
      NEW."title" ILIKE E'%test\u200Btest%' OR
      NEW."title" ILIKE E'%private event%' OR
      NEW."title" ILIKE E'%private\tevent%' OR
      NEW."title" ILIKE E'%private-event%' OR
      NEW."title" ILIKE E'%private\\_event%' OR
      NEW."title" ILIKE E'%private.event%' OR
      NEW."title" ILIKE E'%private|event%' OR
      NEW."title" ILIKE E'%private/event%' OR
      NEW."title" ILIKE E'%private\\\\event%' OR
      NEW."title" ILIKE E'%private:event%' OR
      NEW."title" ILIKE E'%private;event%' OR
      NEW."title" ILIKE E'%private\u00A0event%' OR
      NEW."title" ILIKE E'%private\u200Bevent%' OR
      NEW."title" ILIKE E'%private party%' OR
      NEW."title" ILIKE E'%private\tparty%' OR
      NEW."title" ILIKE E'%private-party%' OR
      NEW."title" ILIKE E'%private\\_party%' OR
      NEW."title" ILIKE E'%private.party%' OR
      NEW."title" ILIKE E'%private|party%' OR
      NEW."title" ILIKE E'%private/party%' OR
      NEW."title" ILIKE E'%private\\\\party%' OR
      NEW."title" ILIKE E'%private:party%' OR
      NEW."title" ILIKE E'%private;party%' OR
      NEW."title" ILIKE E'%private\u00A0party%' OR
      NEW."title" ILIKE E'%private\u200Bparty%' OR
      NEW."title" ILIKE E'%private parties%' OR
      NEW."title" ILIKE E'%private\tparties%' OR
      NEW."title" ILIKE E'%private-parties%' OR
      NEW."title" ILIKE E'%private\\_parties%' OR
      NEW."title" ILIKE E'%private.parties%' OR
      NEW."title" ILIKE E'%private|parties%' OR
      NEW."title" ILIKE E'%private/parties%' OR
      NEW."title" ILIKE E'%private\\\\parties%' OR
      NEW."title" ILIKE E'%private:parties%' OR
      NEW."title" ILIKE E'%private;parties%' OR
      NEW."title" ILIKE E'%private\u00A0parties%' OR
      NEW."title" ILIKE E'%private\u200Bparties%' OR
      NEW."title" ILIKE E'%private function%' OR
      NEW."title" ILIKE E'%private\tfunction%' OR
      NEW."title" ILIKE E'%private-function%' OR
      NEW."title" ILIKE E'%private\\_function%' OR
      NEW."title" ILIKE E'%private.function%' OR
      NEW."title" ILIKE E'%private|function%' OR
      NEW."title" ILIKE E'%private/function%' OR
      NEW."title" ILIKE E'%private\\\\function%' OR
      NEW."title" ILIKE E'%private:function%' OR
      NEW."title" ILIKE E'%private;function%' OR
      NEW."title" ILIKE E'%private\u00A0function%' OR
      NEW."title" ILIKE E'%private\u200Bfunction%' OR
      NEW."title" ILIKE E'%private gathering%' OR
      NEW."title" ILIKE E'%private\tgathering%' OR
      NEW."title" ILIKE E'%private-gathering%' OR
      NEW."title" ILIKE E'%private\\_gathering%' OR
      NEW."title" ILIKE E'%private.gathering%' OR
      NEW."title" ILIKE E'%private|gathering%' OR
      NEW."title" ILIKE E'%private/gathering%' OR
      NEW."title" ILIKE E'%private\\\\gathering%' OR
      NEW."title" ILIKE E'%private:gathering%' OR
      NEW."title" ILIKE E'%private;gathering%' OR
      NEW."title" ILIKE E'%private\u00A0gathering%' OR
      NEW."title" ILIKE E'%private\u200Bgathering%' OR
      NEW."title" ILIKE E'%invite only%' OR
      NEW."title" ILIKE E'%invite\tonly%' OR
      NEW."title" ILIKE E'%invite-only%' OR
      NEW."title" ILIKE E'%invite\\_only%' OR
      NEW."title" ILIKE E'%invite.only%' OR
      NEW."title" ILIKE E'%invite|only%' OR
      NEW."title" ILIKE E'%invite/only%' OR
      NEW."title" ILIKE E'%invite\\\\only%' OR
      NEW."title" ILIKE E'%invite:only%' OR
      NEW."title" ILIKE E'%invite;only%' OR
      NEW."title" ILIKE E'%invite\u00A0only%' OR
      NEW."title" ILIKE E'%invite\u200Bonly%' OR
      NEW."title" ILIKE E'%invites only%' OR
      NEW."title" ILIKE E'%invites\tonly%' OR
      NEW."title" ILIKE E'%invites-only%' OR
      NEW."title" ILIKE E'%invites\\_only%' OR
      NEW."title" ILIKE E'%invites.only%' OR
      NEW."title" ILIKE E'%invites|only%' OR
      NEW."title" ILIKE E'%invites/only%' OR
      NEW."title" ILIKE E'%invites\\\\only%' OR
      NEW."title" ILIKE E'%invites:only%' OR
      NEW."title" ILIKE E'%invites;only%' OR
      NEW."title" ILIKE E'%invites\u00A0only%' OR
      NEW."title" ILIKE E'%invites\u200Bonly%' OR
      NEW."title" ILIKE E'%invitation only%' OR
      NEW."title" ILIKE E'%invitation\tonly%' OR
      NEW."title" ILIKE E'%invitation-only%' OR
      NEW."title" ILIKE E'%invitation\\_only%' OR
      NEW."title" ILIKE E'%invitation.only%' OR
      NEW."title" ILIKE E'%invitation|only%' OR
      NEW."title" ILIKE E'%invitation/only%' OR
      NEW."title" ILIKE E'%invitation\\\\only%' OR
      NEW."title" ILIKE E'%invitation:only%' OR
      NEW."title" ILIKE E'%invitation;only%' OR
      NEW."title" ILIKE E'%invitation\u00A0only%' OR
      NEW."title" ILIKE E'%invitation\u200Bonly%' OR
      NEW."title" ILIKE E'%by invitation%' OR
      NEW."title" ILIKE E'%by\tinvitation%' OR
      NEW."title" ILIKE E'%by-invitation%' OR
      NEW."title" ILIKE E'%by\\_invitation%' OR
      NEW."title" ILIKE E'%by.invitation%' OR
      NEW."title" ILIKE E'%by|invitation%' OR
      NEW."title" ILIKE E'%by/invitation%' OR
      NEW."title" ILIKE E'%by\\\\invitation%' OR
      NEW."title" ILIKE E'%by:invitation%' OR
      NEW."title" ILIKE E'%by;invitation%' OR
      NEW."title" ILIKE E'%by\u00A0invitation%' OR
      NEW."title" ILIKE E'%by\u200Binvitation%' OR
      NEW."title" ILIKE E'%graduation dinner%' OR
      NEW."title" ILIKE E'%graduation\tdinner%' OR
      NEW."title" ILIKE E'%graduation-dinner%' OR
      NEW."title" ILIKE E'%graduation\\_dinner%' OR
      NEW."title" ILIKE E'%graduation.dinner%' OR
      NEW."title" ILIKE E'%graduation|dinner%' OR
      NEW."title" ILIKE E'%graduation/dinner%' OR
      NEW."title" ILIKE E'%graduation\\\\dinner%' OR
      NEW."title" ILIKE E'%graduation:dinner%' OR
      NEW."title" ILIKE E'%graduation;dinner%' OR
      NEW."title" ILIKE E'%graduation\u00A0dinner%' OR
      NEW."title" ILIKE E'%graduation\u200Bdinner%' OR
      NEW."title" ILIKE E'%graduation ball%' OR
      NEW."title" ILIKE E'%graduation\tball%' OR
      NEW."title" ILIKE E'%graduation-ball%' OR
      NEW."title" ILIKE E'%graduation\\_ball%' OR
      NEW."title" ILIKE E'%graduation.ball%' OR
      NEW."title" ILIKE E'%graduation|ball%' OR
      NEW."title" ILIKE E'%graduation/ball%' OR
      NEW."title" ILIKE E'%graduation\\\\ball%' OR
      NEW."title" ILIKE E'%graduation:ball%' OR
      NEW."title" ILIKE E'%graduation;ball%' OR
      NEW."title" ILIKE E'%graduation\u00A0ball%' OR
      NEW."title" ILIKE E'%graduation\u200Bball%' OR
      NEW."title" ILIKE E'%school formal%' OR
      NEW."title" ILIKE E'%school\tformal%' OR
      NEW."title" ILIKE E'%school-formal%' OR
      NEW."title" ILIKE E'%school\\_formal%' OR
      NEW."title" ILIKE E'%school.formal%' OR
      NEW."title" ILIKE E'%school|formal%' OR
      NEW."title" ILIKE E'%school/formal%' OR
      NEW."title" ILIKE E'%school\\\\formal%' OR
      NEW."title" ILIKE E'%school:formal%' OR
      NEW."title" ILIKE E'%school;formal%' OR
      NEW."title" ILIKE E'%school\u00A0formal%' OR
      NEW."title" ILIKE E'%school\u200Bformal%' OR
      NEW."title" ILIKE E'%\uFF54\uFF45\uFF53\uFF54\u3000\uFF54\uFF45\uFF53\uFF54%' OR
      NEW."title" ILIKE E'%\uFF50\uFF52\uFF49\uFF56\uFF41\uFF54\uFF45\u3000\uFF45\uFF56\uFF45\uFF4E\uFF54%' OR
      NEW."title" ILIKE E'%\uFF50\uFF52\uFF49\uFF56\uFF41\uFF54\uFF45\u3000\uFF50\uFF41\uFF52\uFF54\uFF59%' OR
      NEW."title" ILIKE E'%\uFF49\uFF4E\uFF56\uFF49\uFF54\uFF45\u3000\uFF4F\uFF4E\uFF4C\uFF59%' OR
      NEW."title" ILIKE E'%\uFF49\uFF4E\uFF56\uFF49\uFF54\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF4F\uFF4E\uFF4C\uFF59%' OR
      NEW."title" ILIKE E'%\uFF53\uFF43\uFF48\uFF4F\uFF4F\uFF4C\u3000\uFF46\uFF4F\uFF52\uFF4D\uFF41\uFF4C%' OR
      NEW."title" ILIKE E'%\uFF47\uFF52\uFF41\uFF44\uFF55\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF44\uFF49\uFF4E\uFF4E\uFF45\uFF52%' OR
      NEW."title" ILIKE E'%\uFF47\uFF52\uFF41\uFF44\uFF55\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF42\uFF41\uFF4C\uFF4C%' OR
      NEW."title" ILIKE E'\uFF54\uFF45\uFF53\uFF54\u3000%' OR
      NEW."title" ILIKE E'\uFF51\uFF41\u3000\uFF54\uFF45\uFF53\uFF54%'
  );
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION status_sql_hidden_flag() RETURNS trigger AS $fn$
BEGIN
  NEW."statusSqlHidden" := (
      (NEW."status" ILIKE E'%n%' OR
        NEW."status" ILIKE E'%N%' OR
        NEW."status" ILIKE E'%\uFF4E%' OR
        NEW."status" ILIKE E'%\uFF2E%' OR
        NEW."status" ILIKE E'%\u00D1%' OR
        NEW."status" ILIKE E'%\u00F1%' OR
        NEW."status" ILIKE E'%\u0143%' OR
        NEW."status" ILIKE E'%\u0144%' OR
        NEW."status" ILIKE E'%\u0145%' OR
        NEW."status" ILIKE E'%\u0146%' OR
        NEW."status" ILIKE E'%\u0147%' OR
        NEW."status" ILIKE E'%\u0148%' OR
        NEW."status" ILIKE E'%\u01F8%' OR
        NEW."status" ILIKE E'%\u01F9%' OR
        NEW."status" ILIKE E'%\u1E44%' OR
        NEW."status" ILIKE E'%\u1E45%' OR
        NEW."status" ILIKE E'%\u1E46%' OR
        NEW."status" ILIKE E'%\u1E47%' OR
        NEW."status" ILIKE E'%\u1E48%' OR
        NEW."status" ILIKE E'%\u1E49%' OR
        NEW."status" ILIKE E'%\u1E4A%' OR
        NEW."status" ILIKE E'%\u1E4B%' OR
        NEW."status" ILIKE E'%\u2099%' OR
        NEW."status" ILIKE E'%\u24C3%' OR
        NEW."status" ILIKE E'%\u24DD%') AND
      (NEW."status" ILIKE E'%l%' OR
        NEW."status" ILIKE E'%L%' OR
        NEW."status" ILIKE E'%\uFF4C%' OR
        NEW."status" ILIKE E'%\uFF2C%' OR
        NEW."status" ILIKE E'%\u0139%' OR
        NEW."status" ILIKE E'%\u013A%' OR
        NEW."status" ILIKE E'%\u013B%' OR
        NEW."status" ILIKE E'%\u013C%' OR
        NEW."status" ILIKE E'%\u013D%' OR
        NEW."status" ILIKE E'%\u013E%' OR
        NEW."status" ILIKE E'%\u1E36%' OR
        NEW."status" ILIKE E'%\u1E37%' OR
        NEW."status" ILIKE E'%\u1E38%' OR
        NEW."status" ILIKE E'%\u1E39%' OR
        NEW."status" ILIKE E'%\u1E3A%' OR
        NEW."status" ILIKE E'%\u1E3B%' OR
        NEW."status" ILIKE E'%\u1E3C%' OR
        NEW."status" ILIKE E'%\u1E3D%' OR
        NEW."status" ILIKE E'%\u2097%' OR
        NEW."status" ILIKE E'%\u2113%' OR
        NEW."status" ILIKE E'%\u24C1%' OR
        NEW."status" ILIKE E'%\u24DB%') AND
      (NEW."status" ILIKE E'%c%' OR
        NEW."status" ILIKE E'%C%' OR
        NEW."status" ILIKE E'%\uFF43%' OR
        NEW."status" ILIKE E'%\uFF23%' OR
        NEW."status" ILIKE E'%\u00C7%' OR
        NEW."status" ILIKE E'%\u00E7%' OR
        NEW."status" ILIKE E'%\u0106%' OR
        NEW."status" ILIKE E'%\u0107%' OR
        NEW."status" ILIKE E'%\u0108%' OR
        NEW."status" ILIKE E'%\u0109%' OR
        NEW."status" ILIKE E'%\u010A%' OR
        NEW."status" ILIKE E'%\u010B%' OR
        NEW."status" ILIKE E'%\u010C%' OR
        NEW."status" ILIKE E'%\u010D%' OR
        NEW."status" ILIKE E'%\u1E08%' OR
        NEW."status" ILIKE E'%\u1E09%' OR
        NEW."status" ILIKE E'%\u24B8%' OR
        NEW."status" ILIKE E'%\u24D2%') AND
      (NEW."status" ILIKE E'%a%' OR
        NEW."status" ILIKE E'%A%' OR
        NEW."status" ILIKE E'%\uFF41%' OR
        NEW."status" ILIKE E'%\uFF21%' OR
        NEW."status" ILIKE E'%\u00AA%' OR
        NEW."status" ILIKE E'%\u00C0%' OR
        NEW."status" ILIKE E'%\u00C1%' OR
        NEW."status" ILIKE E'%\u00C2%' OR
        NEW."status" ILIKE E'%\u00C3%' OR
        NEW."status" ILIKE E'%\u00C4%' OR
        NEW."status" ILIKE E'%\u00C5%' OR
        NEW."status" ILIKE E'%\u00E0%' OR
        NEW."status" ILIKE E'%\u00E1%' OR
        NEW."status" ILIKE E'%\u00E2%' OR
        NEW."status" ILIKE E'%\u00E3%' OR
        NEW."status" ILIKE E'%\u00E4%' OR
        NEW."status" ILIKE E'%\u00E5%' OR
        NEW."status" ILIKE E'%\u0100%' OR
        NEW."status" ILIKE E'%\u0101%' OR
        NEW."status" ILIKE E'%\u0102%' OR
        NEW."status" ILIKE E'%\u0103%' OR
        NEW."status" ILIKE E'%\u0104%' OR
        NEW."status" ILIKE E'%\u0105%' OR
        NEW."status" ILIKE E'%\u01CD%' OR
        NEW."status" ILIKE E'%\u01CE%' OR
        NEW."status" ILIKE E'%\u01DE%' OR
        NEW."status" ILIKE E'%\u01DF%' OR
        NEW."status" ILIKE E'%\u01E0%' OR
        NEW."status" ILIKE E'%\u01E1%' OR
        NEW."status" ILIKE E'%\u01FA%' OR
        NEW."status" ILIKE E'%\u01FB%' OR
        NEW."status" ILIKE E'%\u0200%' OR
        NEW."status" ILIKE E'%\u0201%' OR
        NEW."status" ILIKE E'%\u0202%' OR
        NEW."status" ILIKE E'%\u0203%' OR
        NEW."status" ILIKE E'%\u0226%' OR
        NEW."status" ILIKE E'%\u0227%' OR
        NEW."status" ILIKE E'%\u1E00%' OR
        NEW."status" ILIKE E'%\u1E01%' OR
        NEW."status" ILIKE E'%\u1EA0%' OR
        NEW."status" ILIKE E'%\u1EA1%' OR
        NEW."status" ILIKE E'%\u1EA2%' OR
        NEW."status" ILIKE E'%\u1EA3%' OR
        NEW."status" ILIKE E'%\u1EA4%' OR
        NEW."status" ILIKE E'%\u1EA5%' OR
        NEW."status" ILIKE E'%\u1EA6%' OR
        NEW."status" ILIKE E'%\u1EA7%' OR
        NEW."status" ILIKE E'%\u1EA8%' OR
        NEW."status" ILIKE E'%\u1EA9%' OR
        NEW."status" ILIKE E'%\u1EAA%' OR
        NEW."status" ILIKE E'%\u1EAB%' OR
        NEW."status" ILIKE E'%\u1EAC%' OR
        NEW."status" ILIKE E'%\u1EAD%' OR
        NEW."status" ILIKE E'%\u1EAE%' OR
        NEW."status" ILIKE E'%\u1EAF%' OR
        NEW."status" ILIKE E'%\u1EB0%' OR
        NEW."status" ILIKE E'%\u1EB1%' OR
        NEW."status" ILIKE E'%\u1EB2%' OR
        NEW."status" ILIKE E'%\u1EB3%' OR
        NEW."status" ILIKE E'%\u1EB4%' OR
        NEW."status" ILIKE E'%\u1EB5%' OR
        NEW."status" ILIKE E'%\u1EB6%' OR
        NEW."status" ILIKE E'%\u1EB7%' OR
        NEW."status" ILIKE E'%\u2090%' OR
        NEW."status" ILIKE E'%\u24B6%' OR
        NEW."status" ILIKE E'%\u24D0%')
    ) AND lower(NEW."status") NOT IN (
        lower(E'not cancelled'),
        lower(E'not  cancelled'),
        lower(E'not\tcancelled'),
        lower(E'not\t\tcancelled'),
        lower(E'not-cancelled'),
        lower(E'not--cancelled'),
        lower(E'not_cancelled'),
        lower(E'not__cancelled'),
        lower(E'not - cancelled'),
        lower(E'not -cancelled'),
        lower(E'not- cancelled'),
        lower(E'not.cancelled'),
        lower(E'not..cancelled'),
        lower(E'not/cancelled'),
        lower(E'not//cancelled'),
        lower(E'not|cancelled'),
        lower(E'not||cancelled'),
        lower(E'not:cancelled'),
        lower(E'not::cancelled'),
        lower(E'not;cancelled'),
        lower(E'not;;cancelled'),
        lower(E'not\\cancelled'),
        lower(E'not\u000Bcancelled'),
        lower(E'not\fcancelled'),
        lower(E'not\rcancelled'),
        lower(E'notcancelled'),
        lower(E'not\u00A0cancelled'),
        lower(E'\uFF4E\uFF4F\uFF54\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E' not cancelled'),
        lower(E'not cancelled '),
        lower(E' not cancelled '),
        lower(E'\tnot cancelled'),
        lower(E'not cancelled\t'),
        lower(E'\tnot cancelled\t'),
        lower(E'\nnot cancelled'),
        lower(E'not cancelled\n'),
        lower(E'\nnot cancelled\n'),
        lower(E'\rnot cancelled'),
        lower(E'not cancelled\r'),
        lower(E'\rnot cancelled\r'),
        lower(E'\u000Bnot cancelled'),
        lower(E'not cancelled\u000B'),
        lower(E'\u000Bnot cancelled\u000B'),
        lower(E'\fnot cancelled'),
        lower(E'not cancelled\f'),
        lower(E'\fnot cancelled\f'),
        lower(E'\u00A0not cancelled'),
        lower(E'not cancelled\u00A0'),
        lower(E'\u00A0not cancelled\u00A0'),
        lower(E'\tnot cancelled\n'),
        lower(E'\nnot cancelled\t'),
        lower(E'  not cancelled'),
        lower(E'not cancelled  '),
        lower(E'\t\tnot cancelled'),
        lower(E'not cancelled\t\t'),
        lower(E'not cancelled.'),
        lower(E'not cancelled!'),
        lower(E'not cancelled,'),
        lower(E'not cancelled:'),
        lower(E'not cancelled;'),
        lower(E'not cancelled!!'),
        lower(E' not cancelled.'),
        lower(E'(not cancelled)'),
        lower(E'[not cancelled]'),
        lower(E' not-cancelled'),
        lower(E'not-cancelled '),
        lower(E' not-cancelled '),
        lower(E'\tnot-cancelled'),
        lower(E'not-cancelled\t'),
        lower(E'\tnot-cancelled\t'),
        lower(E'\nnot-cancelled'),
        lower(E'not-cancelled\n'),
        lower(E'\nnot-cancelled\n'),
        lower(E'\rnot-cancelled'),
        lower(E'not-cancelled\r'),
        lower(E'\rnot-cancelled\r'),
        lower(E'\u000Bnot-cancelled'),
        lower(E'not-cancelled\u000B'),
        lower(E'\u000Bnot-cancelled\u000B'),
        lower(E'\fnot-cancelled'),
        lower(E'not-cancelled\f'),
        lower(E'\fnot-cancelled\f'),
        lower(E'\u00A0not-cancelled'),
        lower(E'not-cancelled\u00A0'),
        lower(E'\u00A0not-cancelled\u00A0'),
        lower(E'\tnot-cancelled\n'),
        lower(E'\nnot-cancelled\t'),
        lower(E'  not-cancelled'),
        lower(E'not-cancelled  '),
        lower(E'\t\tnot-cancelled'),
        lower(E'not-cancelled\t\t'),
        lower(E'not-cancelled.'),
        lower(E'not-cancelled!'),
        lower(E'not-cancelled,'),
        lower(E'not-cancelled:'),
        lower(E'not-cancelled;'),
        lower(E'not-cancelled!!'),
        lower(E' not-cancelled.'),
        lower(E'(not-cancelled)'),
        lower(E'[not-cancelled]'),
        lower(E' not_cancelled'),
        lower(E'not_cancelled '),
        lower(E' not_cancelled '),
        lower(E'\tnot_cancelled'),
        lower(E'not_cancelled\t'),
        lower(E'\tnot_cancelled\t'),
        lower(E'\nnot_cancelled'),
        lower(E'not_cancelled\n'),
        lower(E'\nnot_cancelled\n'),
        lower(E'\rnot_cancelled'),
        lower(E'not_cancelled\r'),
        lower(E'\rnot_cancelled\r'),
        lower(E'\u000Bnot_cancelled'),
        lower(E'not_cancelled\u000B'),
        lower(E'\u000Bnot_cancelled\u000B'),
        lower(E'\fnot_cancelled'),
        lower(E'not_cancelled\f'),
        lower(E'\fnot_cancelled\f'),
        lower(E'\u00A0not_cancelled'),
        lower(E'not_cancelled\u00A0'),
        lower(E'\u00A0not_cancelled\u00A0'),
        lower(E'\tnot_cancelled\n'),
        lower(E'\nnot_cancelled\t'),
        lower(E'  not_cancelled'),
        lower(E'not_cancelled  '),
        lower(E'\t\tnot_cancelled'),
        lower(E'not_cancelled\t\t'),
        lower(E'not_cancelled.'),
        lower(E'not_cancelled!'),
        lower(E'not_cancelled,'),
        lower(E'not_cancelled:'),
        lower(E'not_cancelled;'),
        lower(E'not_cancelled!!'),
        lower(E' not_cancelled.'),
        lower(E'(not_cancelled)'),
        lower(E'[not_cancelled]'),
        lower(E' notcancelled'),
        lower(E'notcancelled '),
        lower(E' notcancelled '),
        lower(E'\tnotcancelled'),
        lower(E'notcancelled\t'),
        lower(E'\tnotcancelled\t'),
        lower(E'\nnotcancelled'),
        lower(E'notcancelled\n'),
        lower(E'\nnotcancelled\n'),
        lower(E'\rnotcancelled'),
        lower(E'notcancelled\r'),
        lower(E'\rnotcancelled\r'),
        lower(E'\u000Bnotcancelled'),
        lower(E'notcancelled\u000B'),
        lower(E'\u000Bnotcancelled\u000B'),
        lower(E'\fnotcancelled'),
        lower(E'notcancelled\f'),
        lower(E'\fnotcancelled\f'),
        lower(E'\u00A0notcancelled'),
        lower(E'notcancelled\u00A0'),
        lower(E'\u00A0notcancelled\u00A0'),
        lower(E'\tnotcancelled\n'),
        lower(E'\nnotcancelled\t'),
        lower(E'  notcancelled'),
        lower(E'notcancelled  '),
        lower(E'\t\tnotcancelled'),
        lower(E'notcancelled\t\t'),
        lower(E'notcancelled.'),
        lower(E'notcancelled!'),
        lower(E'notcancelled,'),
        lower(E'notcancelled:'),
        lower(E'notcancelled;'),
        lower(E'notcancelled!!'),
        lower(E' notcancelled.'),
        lower(E'(notcancelled)'),
        lower(E'[notcancelled]'),
        lower(E'not canceled'),
        lower(E'not  canceled'),
        lower(E'not\tcanceled'),
        lower(E'not\t\tcanceled'),
        lower(E'not-canceled'),
        lower(E'not--canceled'),
        lower(E'not_canceled'),
        lower(E'not__canceled'),
        lower(E'not - canceled'),
        lower(E'not -canceled'),
        lower(E'not- canceled'),
        lower(E'not.canceled'),
        lower(E'not..canceled'),
        lower(E'not/canceled'),
        lower(E'not//canceled'),
        lower(E'not|canceled'),
        lower(E'not||canceled'),
        lower(E'not:canceled'),
        lower(E'not::canceled'),
        lower(E'not;canceled'),
        lower(E'not;;canceled'),
        lower(E'not\\canceled'),
        lower(E'not\u000Bcanceled'),
        lower(E'not\fcanceled'),
        lower(E'not\rcanceled'),
        lower(E'notcanceled'),
        lower(E'not\u00A0canceled'),
        lower(E'\uFF4E\uFF4F\uFF54\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E' not canceled'),
        lower(E'not canceled '),
        lower(E' not canceled '),
        lower(E'\tnot canceled'),
        lower(E'not canceled\t'),
        lower(E'\tnot canceled\t'),
        lower(E'\nnot canceled'),
        lower(E'not canceled\n'),
        lower(E'\nnot canceled\n'),
        lower(E'\rnot canceled'),
        lower(E'not canceled\r'),
        lower(E'\rnot canceled\r'),
        lower(E'\u000Bnot canceled'),
        lower(E'not canceled\u000B'),
        lower(E'\u000Bnot canceled\u000B'),
        lower(E'\fnot canceled'),
        lower(E'not canceled\f'),
        lower(E'\fnot canceled\f'),
        lower(E'\u00A0not canceled'),
        lower(E'not canceled\u00A0'),
        lower(E'\u00A0not canceled\u00A0'),
        lower(E'\tnot canceled\n'),
        lower(E'\nnot canceled\t'),
        lower(E'  not canceled'),
        lower(E'not canceled  '),
        lower(E'\t\tnot canceled'),
        lower(E'not canceled\t\t'),
        lower(E'not canceled.'),
        lower(E'not canceled!'),
        lower(E'not canceled,'),
        lower(E'not canceled:'),
        lower(E'not canceled;'),
        lower(E'not canceled!!'),
        lower(E' not canceled.'),
        lower(E'(not canceled)'),
        lower(E'[not canceled]'),
        lower(E' not-canceled'),
        lower(E'not-canceled '),
        lower(E' not-canceled '),
        lower(E'\tnot-canceled'),
        lower(E'not-canceled\t'),
        lower(E'\tnot-canceled\t'),
        lower(E'\nnot-canceled'),
        lower(E'not-canceled\n'),
        lower(E'\nnot-canceled\n'),
        lower(E'\rnot-canceled'),
        lower(E'not-canceled\r'),
        lower(E'\rnot-canceled\r'),
        lower(E'\u000Bnot-canceled'),
        lower(E'not-canceled\u000B'),
        lower(E'\u000Bnot-canceled\u000B'),
        lower(E'\fnot-canceled'),
        lower(E'not-canceled\f'),
        lower(E'\fnot-canceled\f'),
        lower(E'\u00A0not-canceled'),
        lower(E'not-canceled\u00A0'),
        lower(E'\u00A0not-canceled\u00A0'),
        lower(E'\tnot-canceled\n'),
        lower(E'\nnot-canceled\t'),
        lower(E'  not-canceled'),
        lower(E'not-canceled  '),
        lower(E'\t\tnot-canceled'),
        lower(E'not-canceled\t\t'),
        lower(E'not-canceled.'),
        lower(E'not-canceled!'),
        lower(E'not-canceled,'),
        lower(E'not-canceled:'),
        lower(E'not-canceled;'),
        lower(E'not-canceled!!'),
        lower(E' not-canceled.'),
        lower(E'(not-canceled)'),
        lower(E'[not-canceled]'),
        lower(E' not_canceled'),
        lower(E'not_canceled '),
        lower(E' not_canceled '),
        lower(E'\tnot_canceled'),
        lower(E'not_canceled\t'),
        lower(E'\tnot_canceled\t'),
        lower(E'\nnot_canceled'),
        lower(E'not_canceled\n'),
        lower(E'\nnot_canceled\n'),
        lower(E'\rnot_canceled'),
        lower(E'not_canceled\r'),
        lower(E'\rnot_canceled\r'),
        lower(E'\u000Bnot_canceled'),
        lower(E'not_canceled\u000B'),
        lower(E'\u000Bnot_canceled\u000B'),
        lower(E'\fnot_canceled'),
        lower(E'not_canceled\f'),
        lower(E'\fnot_canceled\f'),
        lower(E'\u00A0not_canceled'),
        lower(E'not_canceled\u00A0'),
        lower(E'\u00A0not_canceled\u00A0'),
        lower(E'\tnot_canceled\n'),
        lower(E'\nnot_canceled\t'),
        lower(E'  not_canceled'),
        lower(E'not_canceled  '),
        lower(E'\t\tnot_canceled'),
        lower(E'not_canceled\t\t'),
        lower(E'not_canceled.'),
        lower(E'not_canceled!'),
        lower(E'not_canceled,'),
        lower(E'not_canceled:'),
        lower(E'not_canceled;'),
        lower(E'not_canceled!!'),
        lower(E' not_canceled.'),
        lower(E'(not_canceled)'),
        lower(E'[not_canceled]'),
        lower(E' notcanceled'),
        lower(E'notcanceled '),
        lower(E' notcanceled '),
        lower(E'\tnotcanceled'),
        lower(E'notcanceled\t'),
        lower(E'\tnotcanceled\t'),
        lower(E'\nnotcanceled'),
        lower(E'notcanceled\n'),
        lower(E'\nnotcanceled\n'),
        lower(E'\rnotcanceled'),
        lower(E'notcanceled\r'),
        lower(E'\rnotcanceled\r'),
        lower(E'\u000Bnotcanceled'),
        lower(E'notcanceled\u000B'),
        lower(E'\u000Bnotcanceled\u000B'),
        lower(E'\fnotcanceled'),
        lower(E'notcanceled\f'),
        lower(E'\fnotcanceled\f'),
        lower(E'\u00A0notcanceled'),
        lower(E'notcanceled\u00A0'),
        lower(E'\u00A0notcanceled\u00A0'),
        lower(E'\tnotcanceled\n'),
        lower(E'\nnotcanceled\t'),
        lower(E'  notcanceled'),
        lower(E'notcanceled  '),
        lower(E'\t\tnotcanceled'),
        lower(E'notcanceled\t\t'),
        lower(E'notcanceled.'),
        lower(E'notcanceled!'),
        lower(E'notcanceled,'),
        lower(E'notcanceled:'),
        lower(E'notcanceled;'),
        lower(E'notcanceled!!'),
        lower(E' notcanceled.'),
        lower(E'(notcanceled)'),
        lower(E'[notcanceled]'),
        lower(E'not cancellation'),
        lower(E'not  cancellation'),
        lower(E'not\tcancellation'),
        lower(E'not\t\tcancellation'),
        lower(E'not-cancellation'),
        lower(E'not--cancellation'),
        lower(E'not_cancellation'),
        lower(E'not__cancellation'),
        lower(E'not - cancellation'),
        lower(E'not -cancellation'),
        lower(E'not- cancellation'),
        lower(E'not.cancellation'),
        lower(E'not..cancellation'),
        lower(E'not/cancellation'),
        lower(E'not//cancellation'),
        lower(E'not|cancellation'),
        lower(E'not||cancellation'),
        lower(E'not:cancellation'),
        lower(E'not::cancellation'),
        lower(E'not;cancellation'),
        lower(E'not;;cancellation'),
        lower(E'not\\cancellation'),
        lower(E'not\u000Bcancellation'),
        lower(E'not\fcancellation'),
        lower(E'not\rcancellation'),
        lower(E'notcancellation'),
        lower(E'not\u00A0cancellation'),
        lower(E'\uFF4E\uFF4F\uFF54\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E' not cancellation'),
        lower(E'not cancellation '),
        lower(E' not cancellation '),
        lower(E'\tnot cancellation'),
        lower(E'not cancellation\t'),
        lower(E'\tnot cancellation\t'),
        lower(E'\nnot cancellation'),
        lower(E'not cancellation\n'),
        lower(E'\nnot cancellation\n'),
        lower(E'\rnot cancellation'),
        lower(E'not cancellation\r'),
        lower(E'\rnot cancellation\r'),
        lower(E'\u000Bnot cancellation'),
        lower(E'not cancellation\u000B'),
        lower(E'\u000Bnot cancellation\u000B'),
        lower(E'\fnot cancellation'),
        lower(E'not cancellation\f'),
        lower(E'\fnot cancellation\f'),
        lower(E'\u00A0not cancellation'),
        lower(E'not cancellation\u00A0'),
        lower(E'\u00A0not cancellation\u00A0'),
        lower(E'\tnot cancellation\n'),
        lower(E'\nnot cancellation\t'),
        lower(E'  not cancellation'),
        lower(E'not cancellation  '),
        lower(E'\t\tnot cancellation'),
        lower(E'not cancellation\t\t'),
        lower(E'not cancellation.'),
        lower(E'not cancellation!'),
        lower(E'not cancellation,'),
        lower(E'not cancellation:'),
        lower(E'not cancellation;'),
        lower(E'not cancellation!!'),
        lower(E' not cancellation.'),
        lower(E'(not cancellation)'),
        lower(E'[not cancellation]'),
        lower(E' not-cancellation'),
        lower(E'not-cancellation '),
        lower(E' not-cancellation '),
        lower(E'\tnot-cancellation'),
        lower(E'not-cancellation\t'),
        lower(E'\tnot-cancellation\t'),
        lower(E'\nnot-cancellation'),
        lower(E'not-cancellation\n'),
        lower(E'\nnot-cancellation\n'),
        lower(E'\rnot-cancellation'),
        lower(E'not-cancellation\r'),
        lower(E'\rnot-cancellation\r'),
        lower(E'\u000Bnot-cancellation'),
        lower(E'not-cancellation\u000B'),
        lower(E'\u000Bnot-cancellation\u000B'),
        lower(E'\fnot-cancellation'),
        lower(E'not-cancellation\f'),
        lower(E'\fnot-cancellation\f'),
        lower(E'\u00A0not-cancellation'),
        lower(E'not-cancellation\u00A0'),
        lower(E'\u00A0not-cancellation\u00A0'),
        lower(E'\tnot-cancellation\n'),
        lower(E'\nnot-cancellation\t'),
        lower(E'  not-cancellation'),
        lower(E'not-cancellation  '),
        lower(E'\t\tnot-cancellation'),
        lower(E'not-cancellation\t\t'),
        lower(E'not-cancellation.'),
        lower(E'not-cancellation!'),
        lower(E'not-cancellation,'),
        lower(E'not-cancellation:'),
        lower(E'not-cancellation;'),
        lower(E'not-cancellation!!'),
        lower(E' not-cancellation.'),
        lower(E'(not-cancellation)'),
        lower(E'[not-cancellation]'),
        lower(E' not_cancellation'),
        lower(E'not_cancellation '),
        lower(E' not_cancellation '),
        lower(E'\tnot_cancellation'),
        lower(E'not_cancellation\t'),
        lower(E'\tnot_cancellation\t'),
        lower(E'\nnot_cancellation'),
        lower(E'not_cancellation\n'),
        lower(E'\nnot_cancellation\n'),
        lower(E'\rnot_cancellation'),
        lower(E'not_cancellation\r'),
        lower(E'\rnot_cancellation\r'),
        lower(E'\u000Bnot_cancellation'),
        lower(E'not_cancellation\u000B'),
        lower(E'\u000Bnot_cancellation\u000B'),
        lower(E'\fnot_cancellation'),
        lower(E'not_cancellation\f'),
        lower(E'\fnot_cancellation\f'),
        lower(E'\u00A0not_cancellation'),
        lower(E'not_cancellation\u00A0'),
        lower(E'\u00A0not_cancellation\u00A0'),
        lower(E'\tnot_cancellation\n'),
        lower(E'\nnot_cancellation\t'),
        lower(E'  not_cancellation'),
        lower(E'not_cancellation  '),
        lower(E'\t\tnot_cancellation'),
        lower(E'not_cancellation\t\t'),
        lower(E'not_cancellation.'),
        lower(E'not_cancellation!'),
        lower(E'not_cancellation,'),
        lower(E'not_cancellation:'),
        lower(E'not_cancellation;'),
        lower(E'not_cancellation!!'),
        lower(E' not_cancellation.'),
        lower(E'(not_cancellation)'),
        lower(E'[not_cancellation]'),
        lower(E' notcancellation'),
        lower(E'notcancellation '),
        lower(E' notcancellation '),
        lower(E'\tnotcancellation'),
        lower(E'notcancellation\t'),
        lower(E'\tnotcancellation\t'),
        lower(E'\nnotcancellation'),
        lower(E'notcancellation\n'),
        lower(E'\nnotcancellation\n'),
        lower(E'\rnotcancellation'),
        lower(E'notcancellation\r'),
        lower(E'\rnotcancellation\r'),
        lower(E'\u000Bnotcancellation'),
        lower(E'notcancellation\u000B'),
        lower(E'\u000Bnotcancellation\u000B'),
        lower(E'\fnotcancellation'),
        lower(E'notcancellation\f'),
        lower(E'\fnotcancellation\f'),
        lower(E'\u00A0notcancellation'),
        lower(E'notcancellation\u00A0'),
        lower(E'\u00A0notcancellation\u00A0'),
        lower(E'\tnotcancellation\n'),
        lower(E'\nnotcancellation\t'),
        lower(E'  notcancellation'),
        lower(E'notcancellation  '),
        lower(E'\t\tnotcancellation'),
        lower(E'notcancellation\t\t'),
        lower(E'notcancellation.'),
        lower(E'notcancellation!'),
        lower(E'notcancellation,'),
        lower(E'notcancellation:'),
        lower(E'notcancellation;'),
        lower(E'notcancellation!!'),
        lower(E' notcancellation.'),
        lower(E'(notcancellation)'),
        lower(E'[notcancellation]'),
        lower(E'never cancelled'),
        lower(E'never  cancelled'),
        lower(E'never\tcancelled'),
        lower(E'never\t\tcancelled'),
        lower(E'never-cancelled'),
        lower(E'never--cancelled'),
        lower(E'never_cancelled'),
        lower(E'never__cancelled'),
        lower(E'never - cancelled'),
        lower(E'never -cancelled'),
        lower(E'never- cancelled'),
        lower(E'never.cancelled'),
        lower(E'never..cancelled'),
        lower(E'never/cancelled'),
        lower(E'never//cancelled'),
        lower(E'never|cancelled'),
        lower(E'never||cancelled'),
        lower(E'never:cancelled'),
        lower(E'never::cancelled'),
        lower(E'never;cancelled'),
        lower(E'never;;cancelled'),
        lower(E'never\\cancelled'),
        lower(E'never\u000Bcancelled'),
        lower(E'never\fcancelled'),
        lower(E'never\rcancelled'),
        lower(E'nevercancelled'),
        lower(E'never\u00A0cancelled'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E' never cancelled'),
        lower(E'never cancelled '),
        lower(E' never cancelled '),
        lower(E'\tnever cancelled'),
        lower(E'never cancelled\t'),
        lower(E'\tnever cancelled\t'),
        lower(E'\nnever cancelled'),
        lower(E'never cancelled\n'),
        lower(E'\nnever cancelled\n'),
        lower(E'\rnever cancelled'),
        lower(E'never cancelled\r'),
        lower(E'\rnever cancelled\r'),
        lower(E'\u000Bnever cancelled'),
        lower(E'never cancelled\u000B'),
        lower(E'\u000Bnever cancelled\u000B'),
        lower(E'\fnever cancelled'),
        lower(E'never cancelled\f'),
        lower(E'\fnever cancelled\f'),
        lower(E'\u00A0never cancelled'),
        lower(E'never cancelled\u00A0'),
        lower(E'\u00A0never cancelled\u00A0'),
        lower(E'\tnever cancelled\n'),
        lower(E'\nnever cancelled\t'),
        lower(E'  never cancelled'),
        lower(E'never cancelled  '),
        lower(E'\t\tnever cancelled'),
        lower(E'never cancelled\t\t'),
        lower(E'never cancelled.'),
        lower(E'never cancelled!'),
        lower(E'never cancelled,'),
        lower(E'never cancelled:'),
        lower(E'never cancelled;'),
        lower(E'never cancelled!!'),
        lower(E' never cancelled.'),
        lower(E'(never cancelled)'),
        lower(E'[never cancelled]'),
        lower(E' never-cancelled'),
        lower(E'never-cancelled '),
        lower(E' never-cancelled '),
        lower(E'\tnever-cancelled'),
        lower(E'never-cancelled\t'),
        lower(E'\tnever-cancelled\t'),
        lower(E'\nnever-cancelled'),
        lower(E'never-cancelled\n'),
        lower(E'\nnever-cancelled\n'),
        lower(E'\rnever-cancelled'),
        lower(E'never-cancelled\r'),
        lower(E'\rnever-cancelled\r'),
        lower(E'\u000Bnever-cancelled'),
        lower(E'never-cancelled\u000B'),
        lower(E'\u000Bnever-cancelled\u000B'),
        lower(E'\fnever-cancelled'),
        lower(E'never-cancelled\f'),
        lower(E'\fnever-cancelled\f'),
        lower(E'\u00A0never-cancelled'),
        lower(E'never-cancelled\u00A0'),
        lower(E'\u00A0never-cancelled\u00A0'),
        lower(E'\tnever-cancelled\n'),
        lower(E'\nnever-cancelled\t'),
        lower(E'  never-cancelled'),
        lower(E'never-cancelled  '),
        lower(E'\t\tnever-cancelled'),
        lower(E'never-cancelled\t\t'),
        lower(E'never-cancelled.'),
        lower(E'never-cancelled!'),
        lower(E'never-cancelled,'),
        lower(E'never-cancelled:'),
        lower(E'never-cancelled;'),
        lower(E'never-cancelled!!'),
        lower(E' never-cancelled.'),
        lower(E'(never-cancelled)'),
        lower(E'[never-cancelled]'),
        lower(E' never_cancelled'),
        lower(E'never_cancelled '),
        lower(E' never_cancelled '),
        lower(E'\tnever_cancelled'),
        lower(E'never_cancelled\t'),
        lower(E'\tnever_cancelled\t'),
        lower(E'\nnever_cancelled'),
        lower(E'never_cancelled\n'),
        lower(E'\nnever_cancelled\n'),
        lower(E'\rnever_cancelled'),
        lower(E'never_cancelled\r'),
        lower(E'\rnever_cancelled\r'),
        lower(E'\u000Bnever_cancelled'),
        lower(E'never_cancelled\u000B'),
        lower(E'\u000Bnever_cancelled\u000B'),
        lower(E'\fnever_cancelled'),
        lower(E'never_cancelled\f'),
        lower(E'\fnever_cancelled\f'),
        lower(E'\u00A0never_cancelled'),
        lower(E'never_cancelled\u00A0'),
        lower(E'\u00A0never_cancelled\u00A0'),
        lower(E'\tnever_cancelled\n'),
        lower(E'\nnever_cancelled\t'),
        lower(E'  never_cancelled'),
        lower(E'never_cancelled  '),
        lower(E'\t\tnever_cancelled'),
        lower(E'never_cancelled\t\t'),
        lower(E'never_cancelled.'),
        lower(E'never_cancelled!'),
        lower(E'never_cancelled,'),
        lower(E'never_cancelled:'),
        lower(E'never_cancelled;'),
        lower(E'never_cancelled!!'),
        lower(E' never_cancelled.'),
        lower(E'(never_cancelled)'),
        lower(E'[never_cancelled]'),
        lower(E' nevercancelled'),
        lower(E'nevercancelled '),
        lower(E' nevercancelled '),
        lower(E'\tnevercancelled'),
        lower(E'nevercancelled\t'),
        lower(E'\tnevercancelled\t'),
        lower(E'\nnevercancelled'),
        lower(E'nevercancelled\n'),
        lower(E'\nnevercancelled\n'),
        lower(E'\rnevercancelled'),
        lower(E'nevercancelled\r'),
        lower(E'\rnevercancelled\r'),
        lower(E'\u000Bnevercancelled'),
        lower(E'nevercancelled\u000B'),
        lower(E'\u000Bnevercancelled\u000B'),
        lower(E'\fnevercancelled'),
        lower(E'nevercancelled\f'),
        lower(E'\fnevercancelled\f'),
        lower(E'\u00A0nevercancelled'),
        lower(E'nevercancelled\u00A0'),
        lower(E'\u00A0nevercancelled\u00A0'),
        lower(E'\tnevercancelled\n'),
        lower(E'\nnevercancelled\t'),
        lower(E'  nevercancelled'),
        lower(E'nevercancelled  '),
        lower(E'\t\tnevercancelled'),
        lower(E'nevercancelled\t\t'),
        lower(E'nevercancelled.'),
        lower(E'nevercancelled!'),
        lower(E'nevercancelled,'),
        lower(E'nevercancelled:'),
        lower(E'nevercancelled;'),
        lower(E'nevercancelled!!'),
        lower(E' nevercancelled.'),
        lower(E'(nevercancelled)'),
        lower(E'[nevercancelled]'),
        lower(E'never canceled'),
        lower(E'never  canceled'),
        lower(E'never\tcanceled'),
        lower(E'never\t\tcanceled'),
        lower(E'never-canceled'),
        lower(E'never--canceled'),
        lower(E'never_canceled'),
        lower(E'never__canceled'),
        lower(E'never - canceled'),
        lower(E'never -canceled'),
        lower(E'never- canceled'),
        lower(E'never.canceled'),
        lower(E'never..canceled'),
        lower(E'never/canceled'),
        lower(E'never//canceled'),
        lower(E'never|canceled'),
        lower(E'never||canceled'),
        lower(E'never:canceled'),
        lower(E'never::canceled'),
        lower(E'never;canceled'),
        lower(E'never;;canceled'),
        lower(E'never\\canceled'),
        lower(E'never\u000Bcanceled'),
        lower(E'never\fcanceled'),
        lower(E'never\rcanceled'),
        lower(E'nevercanceled'),
        lower(E'never\u00A0canceled'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E' never canceled'),
        lower(E'never canceled '),
        lower(E' never canceled '),
        lower(E'\tnever canceled'),
        lower(E'never canceled\t'),
        lower(E'\tnever canceled\t'),
        lower(E'\nnever canceled'),
        lower(E'never canceled\n'),
        lower(E'\nnever canceled\n'),
        lower(E'\rnever canceled'),
        lower(E'never canceled\r'),
        lower(E'\rnever canceled\r'),
        lower(E'\u000Bnever canceled'),
        lower(E'never canceled\u000B'),
        lower(E'\u000Bnever canceled\u000B'),
        lower(E'\fnever canceled'),
        lower(E'never canceled\f'),
        lower(E'\fnever canceled\f'),
        lower(E'\u00A0never canceled'),
        lower(E'never canceled\u00A0'),
        lower(E'\u00A0never canceled\u00A0'),
        lower(E'\tnever canceled\n'),
        lower(E'\nnever canceled\t'),
        lower(E'  never canceled'),
        lower(E'never canceled  '),
        lower(E'\t\tnever canceled'),
        lower(E'never canceled\t\t'),
        lower(E'never canceled.'),
        lower(E'never canceled!'),
        lower(E'never canceled,'),
        lower(E'never canceled:'),
        lower(E'never canceled;'),
        lower(E'never canceled!!'),
        lower(E' never canceled.'),
        lower(E'(never canceled)'),
        lower(E'[never canceled]'),
        lower(E' never-canceled'),
        lower(E'never-canceled '),
        lower(E' never-canceled '),
        lower(E'\tnever-canceled'),
        lower(E'never-canceled\t'),
        lower(E'\tnever-canceled\t'),
        lower(E'\nnever-canceled'),
        lower(E'never-canceled\n'),
        lower(E'\nnever-canceled\n'),
        lower(E'\rnever-canceled'),
        lower(E'never-canceled\r'),
        lower(E'\rnever-canceled\r'),
        lower(E'\u000Bnever-canceled'),
        lower(E'never-canceled\u000B'),
        lower(E'\u000Bnever-canceled\u000B'),
        lower(E'\fnever-canceled'),
        lower(E'never-canceled\f'),
        lower(E'\fnever-canceled\f'),
        lower(E'\u00A0never-canceled'),
        lower(E'never-canceled\u00A0'),
        lower(E'\u00A0never-canceled\u00A0'),
        lower(E'\tnever-canceled\n'),
        lower(E'\nnever-canceled\t'),
        lower(E'  never-canceled'),
        lower(E'never-canceled  '),
        lower(E'\t\tnever-canceled'),
        lower(E'never-canceled\t\t'),
        lower(E'never-canceled.'),
        lower(E'never-canceled!'),
        lower(E'never-canceled,'),
        lower(E'never-canceled:'),
        lower(E'never-canceled;'),
        lower(E'never-canceled!!'),
        lower(E' never-canceled.'),
        lower(E'(never-canceled)'),
        lower(E'[never-canceled]'),
        lower(E' never_canceled'),
        lower(E'never_canceled '),
        lower(E' never_canceled '),
        lower(E'\tnever_canceled'),
        lower(E'never_canceled\t'),
        lower(E'\tnever_canceled\t'),
        lower(E'\nnever_canceled'),
        lower(E'never_canceled\n'),
        lower(E'\nnever_canceled\n'),
        lower(E'\rnever_canceled'),
        lower(E'never_canceled\r'),
        lower(E'\rnever_canceled\r'),
        lower(E'\u000Bnever_canceled'),
        lower(E'never_canceled\u000B'),
        lower(E'\u000Bnever_canceled\u000B'),
        lower(E'\fnever_canceled'),
        lower(E'never_canceled\f'),
        lower(E'\fnever_canceled\f'),
        lower(E'\u00A0never_canceled'),
        lower(E'never_canceled\u00A0'),
        lower(E'\u00A0never_canceled\u00A0'),
        lower(E'\tnever_canceled\n'),
        lower(E'\nnever_canceled\t'),
        lower(E'  never_canceled'),
        lower(E'never_canceled  '),
        lower(E'\t\tnever_canceled'),
        lower(E'never_canceled\t\t'),
        lower(E'never_canceled.'),
        lower(E'never_canceled!'),
        lower(E'never_canceled,'),
        lower(E'never_canceled:'),
        lower(E'never_canceled;'),
        lower(E'never_canceled!!'),
        lower(E' never_canceled.'),
        lower(E'(never_canceled)'),
        lower(E'[never_canceled]'),
        lower(E' nevercanceled'),
        lower(E'nevercanceled '),
        lower(E' nevercanceled '),
        lower(E'\tnevercanceled'),
        lower(E'nevercanceled\t'),
        lower(E'\tnevercanceled\t'),
        lower(E'\nnevercanceled'),
        lower(E'nevercanceled\n'),
        lower(E'\nnevercanceled\n'),
        lower(E'\rnevercanceled'),
        lower(E'nevercanceled\r'),
        lower(E'\rnevercanceled\r'),
        lower(E'\u000Bnevercanceled'),
        lower(E'nevercanceled\u000B'),
        lower(E'\u000Bnevercanceled\u000B'),
        lower(E'\fnevercanceled'),
        lower(E'nevercanceled\f'),
        lower(E'\fnevercanceled\f'),
        lower(E'\u00A0nevercanceled'),
        lower(E'nevercanceled\u00A0'),
        lower(E'\u00A0nevercanceled\u00A0'),
        lower(E'\tnevercanceled\n'),
        lower(E'\nnevercanceled\t'),
        lower(E'  nevercanceled'),
        lower(E'nevercanceled  '),
        lower(E'\t\tnevercanceled'),
        lower(E'nevercanceled\t\t'),
        lower(E'nevercanceled.'),
        lower(E'nevercanceled!'),
        lower(E'nevercanceled,'),
        lower(E'nevercanceled:'),
        lower(E'nevercanceled;'),
        lower(E'nevercanceled!!'),
        lower(E' nevercanceled.'),
        lower(E'(nevercanceled)'),
        lower(E'[nevercanceled]'),
        lower(E'never cancellation'),
        lower(E'never  cancellation'),
        lower(E'never\tcancellation'),
        lower(E'never\t\tcancellation'),
        lower(E'never-cancellation'),
        lower(E'never--cancellation'),
        lower(E'never_cancellation'),
        lower(E'never__cancellation'),
        lower(E'never - cancellation'),
        lower(E'never -cancellation'),
        lower(E'never- cancellation'),
        lower(E'never.cancellation'),
        lower(E'never..cancellation'),
        lower(E'never/cancellation'),
        lower(E'never//cancellation'),
        lower(E'never|cancellation'),
        lower(E'never||cancellation'),
        lower(E'never:cancellation'),
        lower(E'never::cancellation'),
        lower(E'never;cancellation'),
        lower(E'never;;cancellation'),
        lower(E'never\\cancellation'),
        lower(E'never\u000Bcancellation'),
        lower(E'never\fcancellation'),
        lower(E'never\rcancellation'),
        lower(E'nevercancellation'),
        lower(E'never\u00A0cancellation'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E' never cancellation'),
        lower(E'never cancellation '),
        lower(E' never cancellation '),
        lower(E'\tnever cancellation'),
        lower(E'never cancellation\t'),
        lower(E'\tnever cancellation\t'),
        lower(E'\nnever cancellation'),
        lower(E'never cancellation\n'),
        lower(E'\nnever cancellation\n'),
        lower(E'\rnever cancellation'),
        lower(E'never cancellation\r'),
        lower(E'\rnever cancellation\r'),
        lower(E'\u000Bnever cancellation'),
        lower(E'never cancellation\u000B'),
        lower(E'\u000Bnever cancellation\u000B'),
        lower(E'\fnever cancellation'),
        lower(E'never cancellation\f'),
        lower(E'\fnever cancellation\f'),
        lower(E'\u00A0never cancellation'),
        lower(E'never cancellation\u00A0'),
        lower(E'\u00A0never cancellation\u00A0'),
        lower(E'\tnever cancellation\n'),
        lower(E'\nnever cancellation\t'),
        lower(E'  never cancellation'),
        lower(E'never cancellation  '),
        lower(E'\t\tnever cancellation'),
        lower(E'never cancellation\t\t'),
        lower(E'never cancellation.'),
        lower(E'never cancellation!'),
        lower(E'never cancellation,'),
        lower(E'never cancellation:'),
        lower(E'never cancellation;'),
        lower(E'never cancellation!!'),
        lower(E' never cancellation.'),
        lower(E'(never cancellation)'),
        lower(E'[never cancellation]'),
        lower(E' never-cancellation'),
        lower(E'never-cancellation '),
        lower(E' never-cancellation '),
        lower(E'\tnever-cancellation'),
        lower(E'never-cancellation\t'),
        lower(E'\tnever-cancellation\t'),
        lower(E'\nnever-cancellation'),
        lower(E'never-cancellation\n'),
        lower(E'\nnever-cancellation\n'),
        lower(E'\rnever-cancellation'),
        lower(E'never-cancellation\r'),
        lower(E'\rnever-cancellation\r'),
        lower(E'\u000Bnever-cancellation'),
        lower(E'never-cancellation\u000B'),
        lower(E'\u000Bnever-cancellation\u000B'),
        lower(E'\fnever-cancellation'),
        lower(E'never-cancellation\f'),
        lower(E'\fnever-cancellation\f'),
        lower(E'\u00A0never-cancellation'),
        lower(E'never-cancellation\u00A0'),
        lower(E'\u00A0never-cancellation\u00A0'),
        lower(E'\tnever-cancellation\n'),
        lower(E'\nnever-cancellation\t'),
        lower(E'  never-cancellation'),
        lower(E'never-cancellation  '),
        lower(E'\t\tnever-cancellation'),
        lower(E'never-cancellation\t\t'),
        lower(E'never-cancellation.'),
        lower(E'never-cancellation!'),
        lower(E'never-cancellation,'),
        lower(E'never-cancellation:'),
        lower(E'never-cancellation;'),
        lower(E'never-cancellation!!'),
        lower(E' never-cancellation.'),
        lower(E'(never-cancellation)'),
        lower(E'[never-cancellation]'),
        lower(E' never_cancellation'),
        lower(E'never_cancellation '),
        lower(E' never_cancellation '),
        lower(E'\tnever_cancellation'),
        lower(E'never_cancellation\t'),
        lower(E'\tnever_cancellation\t'),
        lower(E'\nnever_cancellation'),
        lower(E'never_cancellation\n'),
        lower(E'\nnever_cancellation\n'),
        lower(E'\rnever_cancellation'),
        lower(E'never_cancellation\r'),
        lower(E'\rnever_cancellation\r'),
        lower(E'\u000Bnever_cancellation'),
        lower(E'never_cancellation\u000B'),
        lower(E'\u000Bnever_cancellation\u000B'),
        lower(E'\fnever_cancellation'),
        lower(E'never_cancellation\f'),
        lower(E'\fnever_cancellation\f'),
        lower(E'\u00A0never_cancellation'),
        lower(E'never_cancellation\u00A0'),
        lower(E'\u00A0never_cancellation\u00A0'),
        lower(E'\tnever_cancellation\n'),
        lower(E'\nnever_cancellation\t'),
        lower(E'  never_cancellation'),
        lower(E'never_cancellation  '),
        lower(E'\t\tnever_cancellation'),
        lower(E'never_cancellation\t\t'),
        lower(E'never_cancellation.'),
        lower(E'never_cancellation!'),
        lower(E'never_cancellation,'),
        lower(E'never_cancellation:'),
        lower(E'never_cancellation;'),
        lower(E'never_cancellation!!'),
        lower(E' never_cancellation.'),
        lower(E'(never_cancellation)'),
        lower(E'[never_cancellation]'),
        lower(E' nevercancellation'),
        lower(E'nevercancellation '),
        lower(E' nevercancellation '),
        lower(E'\tnevercancellation'),
        lower(E'nevercancellation\t'),
        lower(E'\tnevercancellation\t'),
        lower(E'\nnevercancellation'),
        lower(E'nevercancellation\n'),
        lower(E'\nnevercancellation\n'),
        lower(E'\rnevercancellation'),
        lower(E'nevercancellation\r'),
        lower(E'\rnevercancellation\r'),
        lower(E'\u000Bnevercancellation'),
        lower(E'nevercancellation\u000B'),
        lower(E'\u000Bnevercancellation\u000B'),
        lower(E'\fnevercancellation'),
        lower(E'nevercancellation\f'),
        lower(E'\fnevercancellation\f'),
        lower(E'\u00A0nevercancellation'),
        lower(E'nevercancellation\u00A0'),
        lower(E'\u00A0nevercancellation\u00A0'),
        lower(E'\tnevercancellation\n'),
        lower(E'\nnevercancellation\t'),
        lower(E'  nevercancellation'),
        lower(E'nevercancellation  '),
        lower(E'\t\tnevercancellation'),
        lower(E'nevercancellation\t\t'),
        lower(E'nevercancellation.'),
        lower(E'nevercancellation!'),
        lower(E'nevercancellation,'),
        lower(E'nevercancellation:'),
        lower(E'nevercancellation;'),
        lower(E'nevercancellation!!'),
        lower(E' nevercancellation.'),
        lower(E'(nevercancellation)'),
        lower(E'[nevercancellation]'),
        lower(E'un cancelled'),
        lower(E'un  cancelled'),
        lower(E'un\tcancelled'),
        lower(E'un\t\tcancelled'),
        lower(E'un-cancelled'),
        lower(E'un--cancelled'),
        lower(E'un_cancelled'),
        lower(E'un__cancelled'),
        lower(E'un - cancelled'),
        lower(E'un -cancelled'),
        lower(E'un- cancelled'),
        lower(E'un.cancelled'),
        lower(E'un..cancelled'),
        lower(E'un/cancelled'),
        lower(E'un//cancelled'),
        lower(E'un|cancelled'),
        lower(E'un||cancelled'),
        lower(E'un:cancelled'),
        lower(E'un::cancelled'),
        lower(E'un;cancelled'),
        lower(E'un;;cancelled'),
        lower(E'un\\cancelled'),
        lower(E'un\u000Bcancelled'),
        lower(E'un\fcancelled'),
        lower(E'un\rcancelled'),
        lower(E'uncancelled'),
        lower(E'un\u00A0cancelled'),
        lower(E'\uFF55\uFF4E\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E' un cancelled'),
        lower(E'un cancelled '),
        lower(E' un cancelled '),
        lower(E'\tun cancelled'),
        lower(E'un cancelled\t'),
        lower(E'\tun cancelled\t'),
        lower(E'\nun cancelled'),
        lower(E'un cancelled\n'),
        lower(E'\nun cancelled\n'),
        lower(E'\run cancelled'),
        lower(E'un cancelled\r'),
        lower(E'\run cancelled\r'),
        lower(E'\u000Bun cancelled'),
        lower(E'un cancelled\u000B'),
        lower(E'\u000Bun cancelled\u000B'),
        lower(E'\fun cancelled'),
        lower(E'un cancelled\f'),
        lower(E'\fun cancelled\f'),
        lower(E'\u00A0un cancelled'),
        lower(E'un cancelled\u00A0'),
        lower(E'\u00A0un cancelled\u00A0'),
        lower(E'\tun cancelled\n'),
        lower(E'\nun cancelled\t'),
        lower(E'  un cancelled'),
        lower(E'un cancelled  '),
        lower(E'\t\tun cancelled'),
        lower(E'un cancelled\t\t'),
        lower(E'un cancelled.'),
        lower(E'un cancelled!'),
        lower(E'un cancelled,'),
        lower(E'un cancelled:'),
        lower(E'un cancelled;'),
        lower(E'un cancelled!!'),
        lower(E' un cancelled.'),
        lower(E'(un cancelled)'),
        lower(E'[un cancelled]'),
        lower(E' un-cancelled'),
        lower(E'un-cancelled '),
        lower(E' un-cancelled '),
        lower(E'\tun-cancelled'),
        lower(E'un-cancelled\t'),
        lower(E'\tun-cancelled\t'),
        lower(E'\nun-cancelled'),
        lower(E'un-cancelled\n'),
        lower(E'\nun-cancelled\n'),
        lower(E'\run-cancelled'),
        lower(E'un-cancelled\r'),
        lower(E'\run-cancelled\r'),
        lower(E'\u000Bun-cancelled'),
        lower(E'un-cancelled\u000B'),
        lower(E'\u000Bun-cancelled\u000B'),
        lower(E'\fun-cancelled'),
        lower(E'un-cancelled\f'),
        lower(E'\fun-cancelled\f'),
        lower(E'\u00A0un-cancelled'),
        lower(E'un-cancelled\u00A0'),
        lower(E'\u00A0un-cancelled\u00A0'),
        lower(E'\tun-cancelled\n'),
        lower(E'\nun-cancelled\t'),
        lower(E'  un-cancelled'),
        lower(E'un-cancelled  '),
        lower(E'\t\tun-cancelled'),
        lower(E'un-cancelled\t\t'),
        lower(E'un-cancelled.'),
        lower(E'un-cancelled!'),
        lower(E'un-cancelled,'),
        lower(E'un-cancelled:'),
        lower(E'un-cancelled;'),
        lower(E'un-cancelled!!'),
        lower(E' un-cancelled.'),
        lower(E'(un-cancelled)'),
        lower(E'[un-cancelled]'),
        lower(E' un_cancelled'),
        lower(E'un_cancelled '),
        lower(E' un_cancelled '),
        lower(E'\tun_cancelled'),
        lower(E'un_cancelled\t'),
        lower(E'\tun_cancelled\t'),
        lower(E'\nun_cancelled'),
        lower(E'un_cancelled\n'),
        lower(E'\nun_cancelled\n'),
        lower(E'\run_cancelled'),
        lower(E'un_cancelled\r'),
        lower(E'\run_cancelled\r'),
        lower(E'\u000Bun_cancelled'),
        lower(E'un_cancelled\u000B'),
        lower(E'\u000Bun_cancelled\u000B'),
        lower(E'\fun_cancelled'),
        lower(E'un_cancelled\f'),
        lower(E'\fun_cancelled\f'),
        lower(E'\u00A0un_cancelled'),
        lower(E'un_cancelled\u00A0'),
        lower(E'\u00A0un_cancelled\u00A0'),
        lower(E'\tun_cancelled\n'),
        lower(E'\nun_cancelled\t'),
        lower(E'  un_cancelled'),
        lower(E'un_cancelled  '),
        lower(E'\t\tun_cancelled'),
        lower(E'un_cancelled\t\t'),
        lower(E'un_cancelled.'),
        lower(E'un_cancelled!'),
        lower(E'un_cancelled,'),
        lower(E'un_cancelled:'),
        lower(E'un_cancelled;'),
        lower(E'un_cancelled!!'),
        lower(E' un_cancelled.'),
        lower(E'(un_cancelled)'),
        lower(E'[un_cancelled]'),
        lower(E' uncancelled'),
        lower(E'uncancelled '),
        lower(E' uncancelled '),
        lower(E'\tuncancelled'),
        lower(E'uncancelled\t'),
        lower(E'\tuncancelled\t'),
        lower(E'\nuncancelled'),
        lower(E'uncancelled\n'),
        lower(E'\nuncancelled\n'),
        lower(E'\runcancelled'),
        lower(E'uncancelled\r'),
        lower(E'\runcancelled\r'),
        lower(E'\u000Buncancelled'),
        lower(E'uncancelled\u000B'),
        lower(E'\u000Buncancelled\u000B'),
        lower(E'\funcancelled'),
        lower(E'uncancelled\f'),
        lower(E'\funcancelled\f'),
        lower(E'\u00A0uncancelled'),
        lower(E'uncancelled\u00A0'),
        lower(E'\u00A0uncancelled\u00A0'),
        lower(E'\tuncancelled\n'),
        lower(E'\nuncancelled\t'),
        lower(E'  uncancelled'),
        lower(E'uncancelled  '),
        lower(E'\t\tuncancelled'),
        lower(E'uncancelled\t\t'),
        lower(E'uncancelled.'),
        lower(E'uncancelled!'),
        lower(E'uncancelled,'),
        lower(E'uncancelled:'),
        lower(E'uncancelled;'),
        lower(E'uncancelled!!'),
        lower(E' uncancelled.'),
        lower(E'(uncancelled)'),
        lower(E'[uncancelled]'),
        lower(E'un canceled'),
        lower(E'un  canceled'),
        lower(E'un\tcanceled'),
        lower(E'un\t\tcanceled'),
        lower(E'un-canceled'),
        lower(E'un--canceled'),
        lower(E'un_canceled'),
        lower(E'un__canceled'),
        lower(E'un - canceled'),
        lower(E'un -canceled'),
        lower(E'un- canceled'),
        lower(E'un.canceled'),
        lower(E'un..canceled'),
        lower(E'un/canceled'),
        lower(E'un//canceled'),
        lower(E'un|canceled'),
        lower(E'un||canceled'),
        lower(E'un:canceled'),
        lower(E'un::canceled'),
        lower(E'un;canceled'),
        lower(E'un;;canceled'),
        lower(E'un\\canceled'),
        lower(E'un\u000Bcanceled'),
        lower(E'un\fcanceled'),
        lower(E'un\rcanceled'),
        lower(E'uncanceled'),
        lower(E'un\u00A0canceled'),
        lower(E'\uFF55\uFF4E\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E' un canceled'),
        lower(E'un canceled '),
        lower(E' un canceled '),
        lower(E'\tun canceled'),
        lower(E'un canceled\t'),
        lower(E'\tun canceled\t'),
        lower(E'\nun canceled'),
        lower(E'un canceled\n'),
        lower(E'\nun canceled\n'),
        lower(E'\run canceled'),
        lower(E'un canceled\r'),
        lower(E'\run canceled\r'),
        lower(E'\u000Bun canceled'),
        lower(E'un canceled\u000B'),
        lower(E'\u000Bun canceled\u000B'),
        lower(E'\fun canceled'),
        lower(E'un canceled\f'),
        lower(E'\fun canceled\f'),
        lower(E'\u00A0un canceled'),
        lower(E'un canceled\u00A0'),
        lower(E'\u00A0un canceled\u00A0'),
        lower(E'\tun canceled\n'),
        lower(E'\nun canceled\t'),
        lower(E'  un canceled'),
        lower(E'un canceled  '),
        lower(E'\t\tun canceled'),
        lower(E'un canceled\t\t'),
        lower(E'un canceled.'),
        lower(E'un canceled!'),
        lower(E'un canceled,'),
        lower(E'un canceled:'),
        lower(E'un canceled;'),
        lower(E'un canceled!!'),
        lower(E' un canceled.'),
        lower(E'(un canceled)'),
        lower(E'[un canceled]'),
        lower(E' un-canceled'),
        lower(E'un-canceled '),
        lower(E' un-canceled '),
        lower(E'\tun-canceled'),
        lower(E'un-canceled\t'),
        lower(E'\tun-canceled\t'),
        lower(E'\nun-canceled'),
        lower(E'un-canceled\n'),
        lower(E'\nun-canceled\n'),
        lower(E'\run-canceled'),
        lower(E'un-canceled\r'),
        lower(E'\run-canceled\r'),
        lower(E'\u000Bun-canceled'),
        lower(E'un-canceled\u000B'),
        lower(E'\u000Bun-canceled\u000B'),
        lower(E'\fun-canceled'),
        lower(E'un-canceled\f'),
        lower(E'\fun-canceled\f'),
        lower(E'\u00A0un-canceled'),
        lower(E'un-canceled\u00A0'),
        lower(E'\u00A0un-canceled\u00A0'),
        lower(E'\tun-canceled\n'),
        lower(E'\nun-canceled\t'),
        lower(E'  un-canceled'),
        lower(E'un-canceled  '),
        lower(E'\t\tun-canceled'),
        lower(E'un-canceled\t\t'),
        lower(E'un-canceled.'),
        lower(E'un-canceled!'),
        lower(E'un-canceled,'),
        lower(E'un-canceled:'),
        lower(E'un-canceled;'),
        lower(E'un-canceled!!'),
        lower(E' un-canceled.'),
        lower(E'(un-canceled)'),
        lower(E'[un-canceled]'),
        lower(E' un_canceled'),
        lower(E'un_canceled '),
        lower(E' un_canceled '),
        lower(E'\tun_canceled'),
        lower(E'un_canceled\t'),
        lower(E'\tun_canceled\t'),
        lower(E'\nun_canceled'),
        lower(E'un_canceled\n'),
        lower(E'\nun_canceled\n'),
        lower(E'\run_canceled'),
        lower(E'un_canceled\r'),
        lower(E'\run_canceled\r'),
        lower(E'\u000Bun_canceled'),
        lower(E'un_canceled\u000B'),
        lower(E'\u000Bun_canceled\u000B'),
        lower(E'\fun_canceled'),
        lower(E'un_canceled\f'),
        lower(E'\fun_canceled\f'),
        lower(E'\u00A0un_canceled'),
        lower(E'un_canceled\u00A0'),
        lower(E'\u00A0un_canceled\u00A0'),
        lower(E'\tun_canceled\n'),
        lower(E'\nun_canceled\t'),
        lower(E'  un_canceled'),
        lower(E'un_canceled  '),
        lower(E'\t\tun_canceled'),
        lower(E'un_canceled\t\t'),
        lower(E'un_canceled.'),
        lower(E'un_canceled!'),
        lower(E'un_canceled,'),
        lower(E'un_canceled:'),
        lower(E'un_canceled;'),
        lower(E'un_canceled!!'),
        lower(E' un_canceled.'),
        lower(E'(un_canceled)'),
        lower(E'[un_canceled]'),
        lower(E' uncanceled'),
        lower(E'uncanceled '),
        lower(E' uncanceled '),
        lower(E'\tuncanceled'),
        lower(E'uncanceled\t'),
        lower(E'\tuncanceled\t'),
        lower(E'\nuncanceled'),
        lower(E'uncanceled\n'),
        lower(E'\nuncanceled\n'),
        lower(E'\runcanceled'),
        lower(E'uncanceled\r'),
        lower(E'\runcanceled\r'),
        lower(E'\u000Buncanceled'),
        lower(E'uncanceled\u000B'),
        lower(E'\u000Buncanceled\u000B'),
        lower(E'\funcanceled'),
        lower(E'uncanceled\f'),
        lower(E'\funcanceled\f'),
        lower(E'\u00A0uncanceled'),
        lower(E'uncanceled\u00A0'),
        lower(E'\u00A0uncanceled\u00A0'),
        lower(E'\tuncanceled\n'),
        lower(E'\nuncanceled\t'),
        lower(E'  uncanceled'),
        lower(E'uncanceled  '),
        lower(E'\t\tuncanceled'),
        lower(E'uncanceled\t\t'),
        lower(E'uncanceled.'),
        lower(E'uncanceled!'),
        lower(E'uncanceled,'),
        lower(E'uncanceled:'),
        lower(E'uncanceled;'),
        lower(E'uncanceled!!'),
        lower(E' uncanceled.'),
        lower(E'(uncanceled)'),
        lower(E'[uncanceled]'),
        lower(E'un cancellation'),
        lower(E'un  cancellation'),
        lower(E'un\tcancellation'),
        lower(E'un\t\tcancellation'),
        lower(E'un-cancellation'),
        lower(E'un--cancellation'),
        lower(E'un_cancellation'),
        lower(E'un__cancellation'),
        lower(E'un - cancellation'),
        lower(E'un -cancellation'),
        lower(E'un- cancellation'),
        lower(E'un.cancellation'),
        lower(E'un..cancellation'),
        lower(E'un/cancellation'),
        lower(E'un//cancellation'),
        lower(E'un|cancellation'),
        lower(E'un||cancellation'),
        lower(E'un:cancellation'),
        lower(E'un::cancellation'),
        lower(E'un;cancellation'),
        lower(E'un;;cancellation'),
        lower(E'un\\cancellation'),
        lower(E'un\u000Bcancellation'),
        lower(E'un\fcancellation'),
        lower(E'un\rcancellation'),
        lower(E'uncancellation'),
        lower(E'un\u00A0cancellation'),
        lower(E'\uFF55\uFF4E\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E' un cancellation'),
        lower(E'un cancellation '),
        lower(E' un cancellation '),
        lower(E'\tun cancellation'),
        lower(E'un cancellation\t'),
        lower(E'\tun cancellation\t'),
        lower(E'\nun cancellation'),
        lower(E'un cancellation\n'),
        lower(E'\nun cancellation\n'),
        lower(E'\run cancellation'),
        lower(E'un cancellation\r'),
        lower(E'\run cancellation\r'),
        lower(E'\u000Bun cancellation'),
        lower(E'un cancellation\u000B'),
        lower(E'\u000Bun cancellation\u000B'),
        lower(E'\fun cancellation'),
        lower(E'un cancellation\f'),
        lower(E'\fun cancellation\f'),
        lower(E'\u00A0un cancellation'),
        lower(E'un cancellation\u00A0'),
        lower(E'\u00A0un cancellation\u00A0'),
        lower(E'\tun cancellation\n'),
        lower(E'\nun cancellation\t'),
        lower(E'  un cancellation'),
        lower(E'un cancellation  '),
        lower(E'\t\tun cancellation'),
        lower(E'un cancellation\t\t'),
        lower(E'un cancellation.'),
        lower(E'un cancellation!'),
        lower(E'un cancellation,'),
        lower(E'un cancellation:'),
        lower(E'un cancellation;'),
        lower(E'un cancellation!!'),
        lower(E' un cancellation.'),
        lower(E'(un cancellation)'),
        lower(E'[un cancellation]'),
        lower(E' un-cancellation'),
        lower(E'un-cancellation '),
        lower(E' un-cancellation '),
        lower(E'\tun-cancellation'),
        lower(E'un-cancellation\t'),
        lower(E'\tun-cancellation\t'),
        lower(E'\nun-cancellation'),
        lower(E'un-cancellation\n'),
        lower(E'\nun-cancellation\n'),
        lower(E'\run-cancellation'),
        lower(E'un-cancellation\r'),
        lower(E'\run-cancellation\r'),
        lower(E'\u000Bun-cancellation'),
        lower(E'un-cancellation\u000B'),
        lower(E'\u000Bun-cancellation\u000B'),
        lower(E'\fun-cancellation'),
        lower(E'un-cancellation\f'),
        lower(E'\fun-cancellation\f'),
        lower(E'\u00A0un-cancellation'),
        lower(E'un-cancellation\u00A0'),
        lower(E'\u00A0un-cancellation\u00A0'),
        lower(E'\tun-cancellation\n'),
        lower(E'\nun-cancellation\t'),
        lower(E'  un-cancellation'),
        lower(E'un-cancellation  '),
        lower(E'\t\tun-cancellation'),
        lower(E'un-cancellation\t\t'),
        lower(E'un-cancellation.'),
        lower(E'un-cancellation!'),
        lower(E'un-cancellation,'),
        lower(E'un-cancellation:'),
        lower(E'un-cancellation;'),
        lower(E'un-cancellation!!'),
        lower(E' un-cancellation.'),
        lower(E'(un-cancellation)'),
        lower(E'[un-cancellation]'),
        lower(E' un_cancellation'),
        lower(E'un_cancellation '),
        lower(E' un_cancellation '),
        lower(E'\tun_cancellation'),
        lower(E'un_cancellation\t'),
        lower(E'\tun_cancellation\t'),
        lower(E'\nun_cancellation'),
        lower(E'un_cancellation\n'),
        lower(E'\nun_cancellation\n'),
        lower(E'\run_cancellation'),
        lower(E'un_cancellation\r'),
        lower(E'\run_cancellation\r'),
        lower(E'\u000Bun_cancellation'),
        lower(E'un_cancellation\u000B'),
        lower(E'\u000Bun_cancellation\u000B'),
        lower(E'\fun_cancellation'),
        lower(E'un_cancellation\f'),
        lower(E'\fun_cancellation\f'),
        lower(E'\u00A0un_cancellation'),
        lower(E'un_cancellation\u00A0'),
        lower(E'\u00A0un_cancellation\u00A0'),
        lower(E'\tun_cancellation\n'),
        lower(E'\nun_cancellation\t'),
        lower(E'  un_cancellation'),
        lower(E'un_cancellation  '),
        lower(E'\t\tun_cancellation'),
        lower(E'un_cancellation\t\t'),
        lower(E'un_cancellation.'),
        lower(E'un_cancellation!'),
        lower(E'un_cancellation,'),
        lower(E'un_cancellation:'),
        lower(E'un_cancellation;'),
        lower(E'un_cancellation!!'),
        lower(E' un_cancellation.'),
        lower(E'(un_cancellation)'),
        lower(E'[un_cancellation]'),
        lower(E' uncancellation'),
        lower(E'uncancellation '),
        lower(E' uncancellation '),
        lower(E'\tuncancellation'),
        lower(E'uncancellation\t'),
        lower(E'\tuncancellation\t'),
        lower(E'\nuncancellation'),
        lower(E'uncancellation\n'),
        lower(E'\nuncancellation\n'),
        lower(E'\runcancellation'),
        lower(E'uncancellation\r'),
        lower(E'\runcancellation\r'),
        lower(E'\u000Buncancellation'),
        lower(E'uncancellation\u000B'),
        lower(E'\u000Buncancellation\u000B'),
        lower(E'\funcancellation'),
        lower(E'uncancellation\f'),
        lower(E'\funcancellation\f'),
        lower(E'\u00A0uncancellation'),
        lower(E'uncancellation\u00A0'),
        lower(E'\u00A0uncancellation\u00A0'),
        lower(E'\tuncancellation\n'),
        lower(E'\nuncancellation\t'),
        lower(E'  uncancellation'),
        lower(E'uncancellation  '),
        lower(E'\t\tuncancellation'),
        lower(E'uncancellation\t\t'),
        lower(E'uncancellation.'),
        lower(E'uncancellation!'),
        lower(E'uncancellation,'),
        lower(E'uncancellation:'),
        lower(E'uncancellation;'),
        lower(E'uncancellation!!'),
        lower(E' uncancellation.'),
        lower(E'(uncancellation)'),
        lower(E'[uncancellation]'),
        lower(E'final call'),
        lower(E'final  call'),
        lower(E'final\tcall'),
        lower(E'final\t\tcall'),
        lower(E'final-call'),
        lower(E'final--call'),
        lower(E'final_call'),
        lower(E'final__call'),
        lower(E'final - call'),
        lower(E'final -call'),
        lower(E'final- call'),
        lower(E'final.call'),
        lower(E'final..call'),
        lower(E'final/call'),
        lower(E'final//call'),
        lower(E'final|call'),
        lower(E'final||call'),
        lower(E'final:call'),
        lower(E'final::call'),
        lower(E'final;call'),
        lower(E'final;;call'),
        lower(E'final\\call'),
        lower(E'final\u000Bcall'),
        lower(E'final\fcall'),
        lower(E'final\rcall'),
        lower(E'finalcall'),
        lower(E'final\u00A0call'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\u3000\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\u3000\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C \uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C \uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\uFF0D\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\uFF0D\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C-\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C-\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\uFF3F\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\uFF3F\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C_\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C_\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E' final call'),
        lower(E'final call '),
        lower(E' final call '),
        lower(E'\tfinal call'),
        lower(E'final call\t'),
        lower(E'\tfinal call\t'),
        lower(E'\nfinal call'),
        lower(E'final call\n'),
        lower(E'\nfinal call\n'),
        lower(E'\rfinal call'),
        lower(E'final call\r'),
        lower(E'\rfinal call\r'),
        lower(E'\u000Bfinal call'),
        lower(E'final call\u000B'),
        lower(E'\u000Bfinal call\u000B'),
        lower(E'\ffinal call'),
        lower(E'final call\f'),
        lower(E'\ffinal call\f'),
        lower(E'\u00A0final call'),
        lower(E'final call\u00A0'),
        lower(E'\u00A0final call\u00A0'),
        lower(E'\tfinal call\n'),
        lower(E'\nfinal call\t'),
        lower(E'  final call'),
        lower(E'final call  '),
        lower(E'\t\tfinal call'),
        lower(E'final call\t\t'),
        lower(E'final call.'),
        lower(E'final call!'),
        lower(E'final call,'),
        lower(E'final call:'),
        lower(E'final call;'),
        lower(E'final call!!'),
        lower(E' final call.'),
        lower(E'(final call)'),
        lower(E'[final call]'),
        lower(E' final-call'),
        lower(E'final-call '),
        lower(E' final-call '),
        lower(E'\tfinal-call'),
        lower(E'final-call\t'),
        lower(E'\tfinal-call\t'),
        lower(E'\nfinal-call'),
        lower(E'final-call\n'),
        lower(E'\nfinal-call\n'),
        lower(E'\rfinal-call'),
        lower(E'final-call\r'),
        lower(E'\rfinal-call\r'),
        lower(E'\u000Bfinal-call'),
        lower(E'final-call\u000B'),
        lower(E'\u000Bfinal-call\u000B'),
        lower(E'\ffinal-call'),
        lower(E'final-call\f'),
        lower(E'\ffinal-call\f'),
        lower(E'\u00A0final-call'),
        lower(E'final-call\u00A0'),
        lower(E'\u00A0final-call\u00A0'),
        lower(E'\tfinal-call\n'),
        lower(E'\nfinal-call\t'),
        lower(E'  final-call'),
        lower(E'final-call  '),
        lower(E'\t\tfinal-call'),
        lower(E'final-call\t\t'),
        lower(E'final-call.'),
        lower(E'final-call!'),
        lower(E'final-call,'),
        lower(E'final-call:'),
        lower(E'final-call;'),
        lower(E'final-call!!'),
        lower(E' final-call.'),
        lower(E'(final-call)'),
        lower(E'[final-call]'),
        lower(E' final_call'),
        lower(E'final_call '),
        lower(E' final_call '),
        lower(E'\tfinal_call'),
        lower(E'final_call\t'),
        lower(E'\tfinal_call\t'),
        lower(E'\nfinal_call'),
        lower(E'final_call\n'),
        lower(E'\nfinal_call\n'),
        lower(E'\rfinal_call'),
        lower(E'final_call\r'),
        lower(E'\rfinal_call\r'),
        lower(E'\u000Bfinal_call'),
        lower(E'final_call\u000B'),
        lower(E'\u000Bfinal_call\u000B'),
        lower(E'\ffinal_call'),
        lower(E'final_call\f'),
        lower(E'\ffinal_call\f'),
        lower(E'\u00A0final_call'),
        lower(E'final_call\u00A0'),
        lower(E'\u00A0final_call\u00A0'),
        lower(E'\tfinal_call\n'),
        lower(E'\nfinal_call\t'),
        lower(E'  final_call'),
        lower(E'final_call  '),
        lower(E'\t\tfinal_call'),
        lower(E'final_call\t\t'),
        lower(E'final_call.'),
        lower(E'final_call!'),
        lower(E'final_call,'),
        lower(E'final_call:'),
        lower(E'final_call;'),
        lower(E'final_call!!'),
        lower(E' final_call.'),
        lower(E'(final_call)'),
        lower(E'[final_call]'),
        lower(E' finalcall'),
        lower(E'finalcall '),
        lower(E' finalcall '),
        lower(E'\tfinalcall'),
        lower(E'finalcall\t'),
        lower(E'\tfinalcall\t'),
        lower(E'\nfinalcall'),
        lower(E'finalcall\n'),
        lower(E'\nfinalcall\n'),
        lower(E'\rfinalcall'),
        lower(E'finalcall\r'),
        lower(E'\rfinalcall\r'),
        lower(E'\u000Bfinalcall'),
        lower(E'finalcall\u000B'),
        lower(E'\u000Bfinalcall\u000B'),
        lower(E'\ffinalcall'),
        lower(E'finalcall\f'),
        lower(E'\ffinalcall\f'),
        lower(E'\u00A0finalcall'),
        lower(E'finalcall\u00A0'),
        lower(E'\u00A0finalcall\u00A0'),
        lower(E'\tfinalcall\n'),
        lower(E'\nfinalcall\t'),
        lower(E'  finalcall'),
        lower(E'finalcall  '),
        lower(E'\t\tfinalcall'),
        lower(E'finalcall\t\t'),
        lower(E'finalcall.'),
        lower(E'finalcall!'),
        lower(E'finalcall,'),
        lower(E'finalcall:'),
        lower(E'finalcall;'),
        lower(E'finalcall!!'),
        lower(E' finalcall.'),
        lower(E'(finalcall)'),
        lower(E'[finalcall]'),
        lower(E'last chance'),
        lower(E'last  chance'),
        lower(E'last\tchance'),
        lower(E'last\t\tchance'),
        lower(E'last-chance'),
        lower(E'last--chance'),
        lower(E'last_chance'),
        lower(E'last__chance'),
        lower(E'last - chance'),
        lower(E'last -chance'),
        lower(E'last- chance'),
        lower(E'last.chance'),
        lower(E'last..chance'),
        lower(E'last/chance'),
        lower(E'last//chance'),
        lower(E'last|chance'),
        lower(E'last||chance'),
        lower(E'last:chance'),
        lower(E'last::chance'),
        lower(E'last;chance'),
        lower(E'last;;chance'),
        lower(E'last\\chance'),
        lower(E'last\u000Bchance'),
        lower(E'last\fchance'),
        lower(E'last\rchance'),
        lower(E'lastchance'),
        lower(E'last\u00A0chance'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\u3000\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\u3000\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54 \uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34 \uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\uFF0D\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\uFF0D\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54-\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34-\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\uFF3F\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\uFF3F\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54_\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34_\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E' last chance'),
        lower(E'last chance '),
        lower(E' last chance '),
        lower(E'\tlast chance'),
        lower(E'last chance\t'),
        lower(E'\tlast chance\t'),
        lower(E'\nlast chance'),
        lower(E'last chance\n'),
        lower(E'\nlast chance\n'),
        lower(E'\rlast chance'),
        lower(E'last chance\r'),
        lower(E'\rlast chance\r'),
        lower(E'\u000Blast chance'),
        lower(E'last chance\u000B'),
        lower(E'\u000Blast chance\u000B'),
        lower(E'\flast chance'),
        lower(E'last chance\f'),
        lower(E'\flast chance\f'),
        lower(E'\u00A0last chance'),
        lower(E'last chance\u00A0'),
        lower(E'\u00A0last chance\u00A0'),
        lower(E'\tlast chance\n'),
        lower(E'\nlast chance\t'),
        lower(E'  last chance'),
        lower(E'last chance  '),
        lower(E'\t\tlast chance'),
        lower(E'last chance\t\t'),
        lower(E'last chance.'),
        lower(E'last chance!'),
        lower(E'last chance,'),
        lower(E'last chance:'),
        lower(E'last chance;'),
        lower(E'last chance!!'),
        lower(E' last chance.'),
        lower(E'(last chance)'),
        lower(E'[last chance]'),
        lower(E' last-chance'),
        lower(E'last-chance '),
        lower(E' last-chance '),
        lower(E'\tlast-chance'),
        lower(E'last-chance\t'),
        lower(E'\tlast-chance\t'),
        lower(E'\nlast-chance'),
        lower(E'last-chance\n'),
        lower(E'\nlast-chance\n'),
        lower(E'\rlast-chance'),
        lower(E'last-chance\r'),
        lower(E'\rlast-chance\r'),
        lower(E'\u000Blast-chance'),
        lower(E'last-chance\u000B'),
        lower(E'\u000Blast-chance\u000B'),
        lower(E'\flast-chance'),
        lower(E'last-chance\f'),
        lower(E'\flast-chance\f'),
        lower(E'\u00A0last-chance'),
        lower(E'last-chance\u00A0'),
        lower(E'\u00A0last-chance\u00A0'),
        lower(E'\tlast-chance\n'),
        lower(E'\nlast-chance\t'),
        lower(E'  last-chance'),
        lower(E'last-chance  '),
        lower(E'\t\tlast-chance'),
        lower(E'last-chance\t\t'),
        lower(E'last-chance.'),
        lower(E'last-chance!'),
        lower(E'last-chance,'),
        lower(E'last-chance:'),
        lower(E'last-chance;'),
        lower(E'last-chance!!'),
        lower(E' last-chance.'),
        lower(E'(last-chance)'),
        lower(E'[last-chance]'),
        lower(E' last_chance'),
        lower(E'last_chance '),
        lower(E' last_chance '),
        lower(E'\tlast_chance'),
        lower(E'last_chance\t'),
        lower(E'\tlast_chance\t'),
        lower(E'\nlast_chance'),
        lower(E'last_chance\n'),
        lower(E'\nlast_chance\n'),
        lower(E'\rlast_chance'),
        lower(E'last_chance\r'),
        lower(E'\rlast_chance\r'),
        lower(E'\u000Blast_chance'),
        lower(E'last_chance\u000B'),
        lower(E'\u000Blast_chance\u000B'),
        lower(E'\flast_chance'),
        lower(E'last_chance\f'),
        lower(E'\flast_chance\f'),
        lower(E'\u00A0last_chance'),
        lower(E'last_chance\u00A0'),
        lower(E'\u00A0last_chance\u00A0'),
        lower(E'\tlast_chance\n'),
        lower(E'\nlast_chance\t'),
        lower(E'  last_chance'),
        lower(E'last_chance  '),
        lower(E'\t\tlast_chance'),
        lower(E'last_chance\t\t'),
        lower(E'last_chance.'),
        lower(E'last_chance!'),
        lower(E'last_chance,'),
        lower(E'last_chance:'),
        lower(E'last_chance;'),
        lower(E'last_chance!!'),
        lower(E' last_chance.'),
        lower(E'(last_chance)'),
        lower(E'[last_chance]'),
        lower(E' lastchance'),
        lower(E'lastchance '),
        lower(E' lastchance '),
        lower(E'\tlastchance'),
        lower(E'lastchance\t'),
        lower(E'\tlastchance\t'),
        lower(E'\nlastchance'),
        lower(E'lastchance\n'),
        lower(E'\nlastchance\n'),
        lower(E'\rlastchance'),
        lower(E'lastchance\r'),
        lower(E'\rlastchance\r'),
        lower(E'\u000Blastchance'),
        lower(E'lastchance\u000B'),
        lower(E'\u000Blastchance\u000B'),
        lower(E'\flastchance'),
        lower(E'lastchance\f'),
        lower(E'\flastchance\f'),
        lower(E'\u00A0lastchance'),
        lower(E'lastchance\u00A0'),
        lower(E'\u00A0lastchance\u00A0'),
        lower(E'\tlastchance\n'),
        lower(E'\nlastchance\t'),
        lower(E'  lastchance'),
        lower(E'lastchance  '),
        lower(E'\t\tlastchance'),
        lower(E'lastchance\t\t'),
        lower(E'lastchance.'),
        lower(E'lastchance!'),
        lower(E'lastchance,'),
        lower(E'lastchance:'),
        lower(E'lastchance;'),
        lower(E'lastchance!!'),
        lower(E' lastchance.'),
        lower(E'(lastchance)'),
        lower(E'[lastchance]'),
        lower(E'local announcement'),
        lower(E'local  announcement'),
        lower(E'local\tannouncement'),
        lower(E'local\t\tannouncement'),
        lower(E'local-announcement'),
        lower(E'local--announcement'),
        lower(E'local_announcement'),
        lower(E'local__announcement'),
        lower(E'local - announcement'),
        lower(E'local -announcement'),
        lower(E'local- announcement'),
        lower(E'local.announcement'),
        lower(E'local..announcement'),
        lower(E'local/announcement'),
        lower(E'local//announcement'),
        lower(E'local|announcement'),
        lower(E'local||announcement'),
        lower(E'local:announcement'),
        lower(E'local::announcement'),
        lower(E'local;announcement'),
        lower(E'local;;announcement'),
        lower(E'local\\announcement'),
        lower(E'local\u000Bannouncement'),
        lower(E'local\fannouncement'),
        lower(E'local\rannouncement'),
        lower(E'localannouncement'),
        lower(E'local\u00A0announcement'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\u3000\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\u3000\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C \uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C \uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF0D\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\uFF0D\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C-\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C-\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF3F\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\uFF3F\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C_\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C_\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E' local announcement'),
        lower(E'local announcement '),
        lower(E' local announcement '),
        lower(E'\tlocal announcement'),
        lower(E'local announcement\t'),
        lower(E'\tlocal announcement\t'),
        lower(E'\nlocal announcement'),
        lower(E'local announcement\n'),
        lower(E'\nlocal announcement\n'),
        lower(E'\rlocal announcement'),
        lower(E'local announcement\r'),
        lower(E'\rlocal announcement\r'),
        lower(E'\u000Blocal announcement'),
        lower(E'local announcement\u000B'),
        lower(E'\u000Blocal announcement\u000B'),
        lower(E'\flocal announcement'),
        lower(E'local announcement\f'),
        lower(E'\flocal announcement\f'),
        lower(E'\u00A0local announcement'),
        lower(E'local announcement\u00A0'),
        lower(E'\u00A0local announcement\u00A0'),
        lower(E'\tlocal announcement\n'),
        lower(E'\nlocal announcement\t'),
        lower(E'  local announcement'),
        lower(E'local announcement  '),
        lower(E'\t\tlocal announcement'),
        lower(E'local announcement\t\t'),
        lower(E'local announcement.'),
        lower(E'local announcement!'),
        lower(E'local announcement,'),
        lower(E'local announcement:'),
        lower(E'local announcement;'),
        lower(E'local announcement!!'),
        lower(E' local announcement.'),
        lower(E'(local announcement)'),
        lower(E'[local announcement]'),
        lower(E' local-announcement'),
        lower(E'local-announcement '),
        lower(E' local-announcement '),
        lower(E'\tlocal-announcement'),
        lower(E'local-announcement\t'),
        lower(E'\tlocal-announcement\t'),
        lower(E'\nlocal-announcement'),
        lower(E'local-announcement\n'),
        lower(E'\nlocal-announcement\n'),
        lower(E'\rlocal-announcement'),
        lower(E'local-announcement\r'),
        lower(E'\rlocal-announcement\r'),
        lower(E'\u000Blocal-announcement'),
        lower(E'local-announcement\u000B'),
        lower(E'\u000Blocal-announcement\u000B'),
        lower(E'\flocal-announcement'),
        lower(E'local-announcement\f'),
        lower(E'\flocal-announcement\f'),
        lower(E'\u00A0local-announcement'),
        lower(E'local-announcement\u00A0'),
        lower(E'\u00A0local-announcement\u00A0'),
        lower(E'\tlocal-announcement\n'),
        lower(E'\nlocal-announcement\t'),
        lower(E'  local-announcement'),
        lower(E'local-announcement  '),
        lower(E'\t\tlocal-announcement'),
        lower(E'local-announcement\t\t'),
        lower(E'local-announcement.'),
        lower(E'local-announcement!'),
        lower(E'local-announcement,'),
        lower(E'local-announcement:'),
        lower(E'local-announcement;'),
        lower(E'local-announcement!!'),
        lower(E' local-announcement.'),
        lower(E'(local-announcement)'),
        lower(E'[local-announcement]'),
        lower(E' local_announcement'),
        lower(E'local_announcement '),
        lower(E' local_announcement '),
        lower(E'\tlocal_announcement'),
        lower(E'local_announcement\t'),
        lower(E'\tlocal_announcement\t'),
        lower(E'\nlocal_announcement'),
        lower(E'local_announcement\n'),
        lower(E'\nlocal_announcement\n'),
        lower(E'\rlocal_announcement'),
        lower(E'local_announcement\r'),
        lower(E'\rlocal_announcement\r'),
        lower(E'\u000Blocal_announcement'),
        lower(E'local_announcement\u000B'),
        lower(E'\u000Blocal_announcement\u000B'),
        lower(E'\flocal_announcement'),
        lower(E'local_announcement\f'),
        lower(E'\flocal_announcement\f'),
        lower(E'\u00A0local_announcement'),
        lower(E'local_announcement\u00A0'),
        lower(E'\u00A0local_announcement\u00A0'),
        lower(E'\tlocal_announcement\n'),
        lower(E'\nlocal_announcement\t'),
        lower(E'  local_announcement'),
        lower(E'local_announcement  '),
        lower(E'\t\tlocal_announcement'),
        lower(E'local_announcement\t\t'),
        lower(E'local_announcement.'),
        lower(E'local_announcement!'),
        lower(E'local_announcement,'),
        lower(E'local_announcement:'),
        lower(E'local_announcement;'),
        lower(E'local_announcement!!'),
        lower(E' local_announcement.'),
        lower(E'(local_announcement)'),
        lower(E'[local_announcement]'),
        lower(E' localannouncement'),
        lower(E'localannouncement '),
        lower(E' localannouncement '),
        lower(E'\tlocalannouncement'),
        lower(E'localannouncement\t'),
        lower(E'\tlocalannouncement\t'),
        lower(E'\nlocalannouncement'),
        lower(E'localannouncement\n'),
        lower(E'\nlocalannouncement\n'),
        lower(E'\rlocalannouncement'),
        lower(E'localannouncement\r'),
        lower(E'\rlocalannouncement\r'),
        lower(E'\u000Blocalannouncement'),
        lower(E'localannouncement\u000B'),
        lower(E'\u000Blocalannouncement\u000B'),
        lower(E'\flocalannouncement'),
        lower(E'localannouncement\f'),
        lower(E'\flocalannouncement\f'),
        lower(E'\u00A0localannouncement'),
        lower(E'localannouncement\u00A0'),
        lower(E'\u00A0localannouncement\u00A0'),
        lower(E'\tlocalannouncement\n'),
        lower(E'\nlocalannouncement\t'),
        lower(E'  localannouncement'),
        lower(E'localannouncement  '),
        lower(E'\t\tlocalannouncement'),
        lower(E'localannouncement\t\t'),
        lower(E'localannouncement.'),
        lower(E'localannouncement!'),
        lower(E'localannouncement,'),
        lower(E'localannouncement:'),
        lower(E'localannouncement;'),
        lower(E'localannouncement!!'),
        lower(E' localannouncement.'),
        lower(E'(localannouncement)'),
        lower(E'[localannouncement]'),
        lower(E'cancer awareness walk'),
        lower(E'cancer  awareness  walk'),
        lower(E'cancer\tawareness\twalk'),
        lower(E'cancer\t\tawareness\t\twalk'),
        lower(E'cancer-awareness-walk'),
        lower(E'cancer--awareness--walk'),
        lower(E'cancer_awareness_walk'),
        lower(E'cancer__awareness__walk'),
        lower(E'cancer - awareness - walk'),
        lower(E'cancer -awareness -walk'),
        lower(E'cancer- awareness- walk'),
        lower(E'cancer.awareness.walk'),
        lower(E'cancer..awareness..walk'),
        lower(E'cancer/awareness/walk'),
        lower(E'cancer//awareness//walk'),
        lower(E'cancer|awareness|walk'),
        lower(E'cancer||awareness||walk'),
        lower(E'cancer:awareness:walk'),
        lower(E'cancer::awareness::walk'),
        lower(E'cancer;awareness;walk'),
        lower(E'cancer;;awareness;;walk'),
        lower(E'cancer\\awareness\\walk'),
        lower(E'cancer\u000Bawareness\u000Bwalk'),
        lower(E'cancer\fawareness\fwalk'),
        lower(E'cancer\rawareness\rwalk'),
        lower(E'cancerawarenesswalk'),
        lower(E'cancer\u00A0awareness\u00A0walk'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\u3000\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\u3000\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\u3000\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\u3000\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52 \uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53 \uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32 \uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33 \uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\uFF0D\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\uFF0D\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\uFF0D\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\uFF0D\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52-\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53-\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32-\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33-\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\uFF3F\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\uFF3F\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\uFF3F\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\uFF3F\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52_\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53_\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32_\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33_\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E' cancer awareness walk'),
        lower(E'cancer awareness walk '),
        lower(E' cancer awareness walk '),
        lower(E'\tcancer awareness walk'),
        lower(E'cancer awareness walk\t'),
        lower(E'\tcancer awareness walk\t'),
        lower(E'\ncancer awareness walk'),
        lower(E'cancer awareness walk\n'),
        lower(E'\ncancer awareness walk\n'),
        lower(E'\rcancer awareness walk'),
        lower(E'cancer awareness walk\r'),
        lower(E'\rcancer awareness walk\r'),
        lower(E'\u000Bcancer awareness walk'),
        lower(E'cancer awareness walk\u000B'),
        lower(E'\u000Bcancer awareness walk\u000B'),
        lower(E'\fcancer awareness walk'),
        lower(E'cancer awareness walk\f'),
        lower(E'\fcancer awareness walk\f'),
        lower(E'\u00A0cancer awareness walk'),
        lower(E'cancer awareness walk\u00A0'),
        lower(E'\u00A0cancer awareness walk\u00A0'),
        lower(E'\tcancer awareness walk\n'),
        lower(E'\ncancer awareness walk\t'),
        lower(E'  cancer awareness walk'),
        lower(E'cancer awareness walk  '),
        lower(E'\t\tcancer awareness walk'),
        lower(E'cancer awareness walk\t\t'),
        lower(E'cancer awareness walk.'),
        lower(E'cancer awareness walk!'),
        lower(E'cancer awareness walk,'),
        lower(E'cancer awareness walk:'),
        lower(E'cancer awareness walk;'),
        lower(E'cancer awareness walk!!'),
        lower(E' cancer awareness walk.'),
        lower(E'(cancer awareness walk)'),
        lower(E'[cancer awareness walk]'),
        lower(E' cancer-awareness-walk'),
        lower(E'cancer-awareness-walk '),
        lower(E' cancer-awareness-walk '),
        lower(E'\tcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\t'),
        lower(E'\tcancer-awareness-walk\t'),
        lower(E'\ncancer-awareness-walk'),
        lower(E'cancer-awareness-walk\n'),
        lower(E'\ncancer-awareness-walk\n'),
        lower(E'\rcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\r'),
        lower(E'\rcancer-awareness-walk\r'),
        lower(E'\u000Bcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\u000B'),
        lower(E'\u000Bcancer-awareness-walk\u000B'),
        lower(E'\fcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\f'),
        lower(E'\fcancer-awareness-walk\f'),
        lower(E'\u00A0cancer-awareness-walk'),
        lower(E'cancer-awareness-walk\u00A0'),
        lower(E'\u00A0cancer-awareness-walk\u00A0'),
        lower(E'\tcancer-awareness-walk\n'),
        lower(E'\ncancer-awareness-walk\t'),
        lower(E'  cancer-awareness-walk'),
        lower(E'cancer-awareness-walk  '),
        lower(E'\t\tcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\t\t'),
        lower(E'cancer-awareness-walk.'),
        lower(E'cancer-awareness-walk!'),
        lower(E'cancer-awareness-walk,'),
        lower(E'cancer-awareness-walk:'),
        lower(E'cancer-awareness-walk;'),
        lower(E'cancer-awareness-walk!!'),
        lower(E' cancer-awareness-walk.'),
        lower(E'(cancer-awareness-walk)'),
        lower(E'[cancer-awareness-walk]'),
        lower(E' cancer_awareness_walk'),
        lower(E'cancer_awareness_walk '),
        lower(E' cancer_awareness_walk '),
        lower(E'\tcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\t'),
        lower(E'\tcancer_awareness_walk\t'),
        lower(E'\ncancer_awareness_walk'),
        lower(E'cancer_awareness_walk\n'),
        lower(E'\ncancer_awareness_walk\n'),
        lower(E'\rcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\r'),
        lower(E'\rcancer_awareness_walk\r'),
        lower(E'\u000Bcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\u000B'),
        lower(E'\u000Bcancer_awareness_walk\u000B'),
        lower(E'\fcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\f'),
        lower(E'\fcancer_awareness_walk\f'),
        lower(E'\u00A0cancer_awareness_walk'),
        lower(E'cancer_awareness_walk\u00A0'),
        lower(E'\u00A0cancer_awareness_walk\u00A0'),
        lower(E'\tcancer_awareness_walk\n'),
        lower(E'\ncancer_awareness_walk\t'),
        lower(E'  cancer_awareness_walk'),
        lower(E'cancer_awareness_walk  '),
        lower(E'\t\tcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\t\t'),
        lower(E'cancer_awareness_walk.'),
        lower(E'cancer_awareness_walk!'),
        lower(E'cancer_awareness_walk,'),
        lower(E'cancer_awareness_walk:'),
        lower(E'cancer_awareness_walk;'),
        lower(E'cancer_awareness_walk!!'),
        lower(E' cancer_awareness_walk.'),
        lower(E'(cancer_awareness_walk)'),
        lower(E'[cancer_awareness_walk]'),
        lower(E' cancerawarenesswalk'),
        lower(E'cancerawarenesswalk '),
        lower(E' cancerawarenesswalk '),
        lower(E'\tcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\t'),
        lower(E'\tcancerawarenesswalk\t'),
        lower(E'\ncancerawarenesswalk'),
        lower(E'cancerawarenesswalk\n'),
        lower(E'\ncancerawarenesswalk\n'),
        lower(E'\rcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\r'),
        lower(E'\rcancerawarenesswalk\r'),
        lower(E'\u000Bcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\u000B'),
        lower(E'\u000Bcancerawarenesswalk\u000B'),
        lower(E'\fcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\f'),
        lower(E'\fcancerawarenesswalk\f'),
        lower(E'\u00A0cancerawarenesswalk'),
        lower(E'cancerawarenesswalk\u00A0'),
        lower(E'\u00A0cancerawarenesswalk\u00A0'),
        lower(E'\tcancerawarenesswalk\n'),
        lower(E'\ncancerawarenesswalk\t'),
        lower(E'  cancerawarenesswalk'),
        lower(E'cancerawarenesswalk  '),
        lower(E'\t\tcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\t\t'),
        lower(E'cancerawarenesswalk.'),
        lower(E'cancerawarenesswalk!'),
        lower(E'cancerawarenesswalk,'),
        lower(E'cancerawarenesswalk:'),
        lower(E'cancerawarenesswalk;'),
        lower(E'cancerawarenesswalk!!'),
        lower(E' cancerawarenesswalk.'),
        lower(E'(cancerawarenesswalk)'),
        lower(E'[cancerawarenesswalk]')
      );
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

-- Step 3: triggers (lock protocol above; brief SHARE ROW
-- EXCLUSIVE). Rows written between column creation and trigger
-- creation are corrected by the backfill; rows written during
-- the backfill carry trigger-computed flags at any cursor
-- position.
SET lock_timeout = '5s';
DROP TRIGGER IF EXISTS event_held_back_title ON "Event";
CREATE TRIGGER event_held_back_title
  BEFORE INSERT OR UPDATE OF "title", "heldBackByTitle" ON "Event"
  FOR EACH ROW EXECUTE FUNCTION held_back_title_flag();
DROP TRIGGER IF EXISTS event_status_sql_hidden ON "Event";
CREATE TRIGGER event_status_sql_hidden
  BEFORE INSERT OR UPDATE OF "status", "statusSqlHidden" ON "Event"
  FOR EACH ROW EXECUTE FUNCTION status_sql_hidden_flag();
DROP TRIGGER IF EXISTS local_listing_held_back_title ON "LocalListing";
CREATE TRIGGER local_listing_held_back_title
  BEFORE INSERT OR UPDATE OF "title", "heldBackByTitle" ON "LocalListing"
  FOR EACH ROW EXECUTE FUNCTION held_back_title_flag();
RESET lock_timeout;

-- Step 4: backfill procedures (2,000 rows per COMMIT; see
-- protocol step 5 for how to CALL and resume).
CREATE OR REPLACE PROCEDURE backfill_event_flags(start_cursor text DEFAULT '')
LANGUAGE plpgsql AS $proc$
DECLARE
  last_id text := coalesce(start_cursor, '');
  batch_ids text[];
  batch_no integer := 0;
  prev_statement_timeout text := current_setting('statement_timeout');
  prev_lock_timeout text := current_setting('lock_timeout');
BEGIN
  PERFORM set_config('statement_timeout', '60s', false);
  PERFORM set_config('lock_timeout', '5s', false);
  LOOP
    SELECT array_agg("id" ORDER BY "id") INTO batch_ids FROM (
      SELECT "id" FROM "Event" WHERE "id" > last_id ORDER BY "id" LIMIT 2000
    ) batch;
    EXIT WHEN batch_ids IS NULL;
    UPDATE "Event" SET "heldBackByTitle" = "heldBackByTitle", "statusSqlHidden" = "statusSqlHidden" WHERE "id" = ANY(batch_ids);
    last_id := batch_ids[array_upper(batch_ids, 1)];
    batch_no := batch_no + 1;
    RAISE NOTICE 'Event flag backfill batch % committed next, last cursor id %', batch_no, last_id;
    COMMIT;
  END LOOP;
  PERFORM set_config('statement_timeout', prev_statement_timeout, false);
  PERFORM set_config('lock_timeout', prev_lock_timeout, false);
  RAISE NOTICE 'Event flag backfill complete, last cursor id %', last_id;
END;
$proc$;

CREATE OR REPLACE PROCEDURE backfill_local_listing_flags(start_cursor text DEFAULT '')
LANGUAGE plpgsql AS $proc$
DECLARE
  last_id text := coalesce(start_cursor, '');
  batch_ids text[];
  batch_no integer := 0;
  prev_statement_timeout text := current_setting('statement_timeout');
  prev_lock_timeout text := current_setting('lock_timeout');
BEGIN
  PERFORM set_config('statement_timeout', '60s', false);
  PERFORM set_config('lock_timeout', '5s', false);
  LOOP
    SELECT array_agg("id" ORDER BY "id") INTO batch_ids FROM (
      SELECT "id" FROM "LocalListing" WHERE "id" > last_id ORDER BY "id" LIMIT 2000
    ) batch;
    EXIT WHEN batch_ids IS NULL;
    UPDATE "LocalListing" SET "heldBackByTitle" = "heldBackByTitle" WHERE "id" = ANY(batch_ids);
    last_id := batch_ids[array_upper(batch_ids, 1)];
    batch_no := batch_no + 1;
    RAISE NOTICE 'LocalListing flag backfill batch % committed next, last cursor id %', batch_no, last_id;
    COMMIT;
  END LOOP;
  PERFORM set_config('statement_timeout', prev_statement_timeout, false);
  PERFORM set_config('lock_timeout', prev_lock_timeout, false);
  RAISE NOTICE 'LocalListing flag backfill complete, last cursor id %', last_id;
END;
$proc$;

-- Run these CALLs as separate statements (protocol step 5):
--   SET statement_timeout = '0';
--   SET lock_timeout = '5s';
--   CALL backfill_event_flags('');
--   CALL backfill_local_listing_flags('');
--   RESET statement_timeout;
--   RESET lock_timeout;

-- Step 5: VERIFY -- record all output; merge is gated on every
-- mismatch count returning 0. The mismatch queries evaluate the
-- old arm predicates per row (positive OR form), so they are
-- the expensive statements in this file: 60s guard, run when
-- the database can bear one full scan per table, and if one
-- times out that is NOT a pass -- re-run it, do not merge on
-- counts alone.
SELECT count(*) FILTER (WHERE "heldBackByTitle") AS event_held,
       count(*) FILTER (WHERE "statusSqlHidden") AS event_status_hidden,
       count(*) AS event_total FROM "Event";
SELECT count(*) FILTER (WHERE "heldBackByTitle") AS local_held,
       count(*) AS local_total FROM "LocalListing";
SELECT tgname, tgrelid::regclass AS on_table FROM pg_trigger
 WHERE tgname IN ('event_held_back_title', 'event_status_sql_hidden',
                  'local_listing_held_back_title') AND NOT tgisinternal
 ORDER BY tgname;
SELECT table_name, column_name, data_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE (table_name, column_name) IN (('Event', 'heldBackByTitle'),
        ('Event', 'statusSqlHidden'), ('LocalListing', 'heldBackByTitle'))
 ORDER BY table_name, column_name;
SELECT proname, length(pg_get_functiondef(oid)) AS def_length,
       md5(pg_get_functiondef(oid)) AS def_md5
  FROM pg_proc WHERE proname IN ('held_back_title_flag', 'status_sql_hidden_flag')
 ORDER BY proname;
SET statement_timeout = '60s';
SELECT count(*) AS event_title_mismatches FROM "Event"
 WHERE "heldBackByTitle" <> (
      "title" ILIKE E'test %' OR
      "title" ILIKE E'qa test %' OR
      "title" ILIKE E'test\t%' OR
      "title" ILIKE E'qa\ttest\t%' OR
      "title" ILIKE E'test\\_%' OR
      "title" ILIKE E'qa\\_test\\_%' OR
      "title" ILIKE E'test-%' OR
      "title" ILIKE E'qa-test-%' OR
      "title" ILIKE E'test:%' OR
      "title" ILIKE E'qa:test:%' OR
      "title" ILIKE E'test.%' OR
      "title" ILIKE E'qa.test.%' OR
      "title" ILIKE E'test|%' OR
      "title" ILIKE E'qa|test|%' OR
      "title" ILIKE E'test/%' OR
      "title" ILIKE E'qa/test/%' OR
      "title" ILIKE E'test(%' OR
      "title" ILIKE E'qa(test(%' OR
      "title" ILIKE E'test)%' OR
      "title" ILIKE E'qa)test)%' OR
      "title" ILIKE E'test\u00A0%' OR
      "title" ILIKE E'qa\u00A0test\u00A0%' OR
      "title" ILIKE E'test\u2014%' OR
      "title" ILIKE E'qa\u2014test\u2014%' OR
      "title" ILIKE E'test\u2013%' OR
      "title" ILIKE E'qa\u2013test\u2013%' OR
      "title" ILIKE E'test  %' OR
      "title" ILIKE E'qa  test  %' OR
      "title" ILIKE E'test - %' OR
      "title" ILIKE E'qa - test - %' OR
      "title" ILIKE E'qa test %' OR
      "title" ILIKE E'qa test\t%' OR
      "title" ILIKE E'qa test\\_%' OR
      "title" ILIKE E'qa test-%' OR
      "title" ILIKE E'qa test:%' OR
      "title" ILIKE E'qa test.%' OR
      "title" ILIKE E'qa test|%' OR
      "title" ILIKE E'qa test/%' OR
      "title" ILIKE E'qa test(%' OR
      "title" ILIKE E'qa test)%' OR
      "title" ILIKE E'qa test\u00A0%' OR
      "title" ILIKE E'qa test\u2014%' OR
      "title" ILIKE E'qa test\u2013%' OR
      "title" ILIKE E'qa test  %' OR
      "title" ILIKE E'qa test - %' OR
      "title" ILIKE E'qa test \u2014%' OR
      "title" ILIKE E'qa test \u2013%' OR
      "title" ILIKE E'test \u2014%' OR
      "title" ILIKE E'test \u2013%' OR
      "title" ILIKE E' test %' OR
      "title" ILIKE E' qa test%' OR
      "title" ILIKE E'  test %' OR
      "title" ILIKE E'  qa test%' OR
      "title" ILIKE E'\ttest %' OR
      "title" ILIKE E'\tqa test%' OR
      "title" ILIKE E'\u00A0test %' OR
      "title" ILIKE E'\u00A0qa test%' OR
      lower("title") = lower(E'test') OR
      lower("title") = lower(E'qa test') OR
      "title" ILIKE E'%[qa %' OR
      "title" ILIKE E'%[qa\t%' OR
      "title" ILIKE E'%[qa\n%' OR
      "title" ILIKE E'%[qa\r%' OR
      "title" ILIKE E'%[qa\\_%' OR
      "title" ILIKE E'%[qa-%' OR
      "title" ILIKE E'%[qa:%' OR
      "title" ILIKE E'%[qa.%' OR
      "title" ILIKE E'%[qa|%' OR
      "title" ILIKE E'%[qa/%' OR
      "title" ILIKE E'%[qa\\\\%' OR
      "title" ILIKE E'%[qa(%' OR
      "title" ILIKE E'%[qa)%' OR
      "title" ILIKE E'%[qa]%' OR
      "title" ILIKE E'%[qa,%' OR
      "title" ILIKE E'%[qa;%' OR
      "title" ILIKE E'%[qa!%' OR
      "title" ILIKE E'%[qa?%' OR
      "title" ILIKE E'%[qa\u00A0%' OR
      "title" ILIKE E'%[qa\u2014%' OR
      "title" ILIKE E'%[qa\u2013%' OR
      "title" ILIKE E'%[qa\u200B%' OR
      "title" ILIKE E'%[qa' OR
      "title" ILIKE E'%[qagig%' OR
      "title" ILIKE E'%[qaevent%' OR
      "title" ILIKE E'%[qashow%' OR
      "title" ILIKE E'%[qanight%' OR
      "title" ILIKE E'%[qalisting%' OR
      "title" ILIKE E'%[ qa]%' OR
      "title" ILIKE E'%[ qa %' OR
      "title" ILIKE E'%[ qa-%' OR
      "title" ILIKE E'%[ qa:%' OR
      "title" ILIKE E'%\uFF3B\uFF51\uFF41\uFF3D%' OR
      "title" ILIKE E'%\uFF3B\uFF51\uFF41\u3000%' OR
      "title" ILIKE E'%[test %' OR
      "title" ILIKE E'%[test\t%' OR
      "title" ILIKE E'%[test\n%' OR
      "title" ILIKE E'%[test\r%' OR
      "title" ILIKE E'%[test\\_%' OR
      "title" ILIKE E'%[test-%' OR
      "title" ILIKE E'%[test:%' OR
      "title" ILIKE E'%[test.%' OR
      "title" ILIKE E'%[test|%' OR
      "title" ILIKE E'%[test/%' OR
      "title" ILIKE E'%[test\\\\%' OR
      "title" ILIKE E'%[test(%' OR
      "title" ILIKE E'%[test)%' OR
      "title" ILIKE E'%[test]%' OR
      "title" ILIKE E'%[test,%' OR
      "title" ILIKE E'%[test;%' OR
      "title" ILIKE E'%[test!%' OR
      "title" ILIKE E'%[test?%' OR
      "title" ILIKE E'%[test\u00A0%' OR
      "title" ILIKE E'%[test\u2014%' OR
      "title" ILIKE E'%[test\u2013%' OR
      "title" ILIKE E'%[test\u200B%' OR
      "title" ILIKE E'%[test' OR
      "title" ILIKE E'%[testgig%' OR
      "title" ILIKE E'%[testevent%' OR
      "title" ILIKE E'%[testshow%' OR
      "title" ILIKE E'%[testnight%' OR
      "title" ILIKE E'%[testlisting%' OR
      "title" ILIKE E'%[ test]%' OR
      "title" ILIKE E'%[ test %' OR
      "title" ILIKE E'%[ test-%' OR
      "title" ILIKE E'%[ test:%' OR
      "title" ILIKE E'%\uFF3B\uFF54\uFF45\uFF53\uFF54\uFF3D%' OR
      "title" ILIKE E'%\uFF3B\uFF54\uFF45\uFF53\uFF54\u3000%' OR
      "title" ILIKE E'%[test0%' OR
      "title" ILIKE E'%[test1%' OR
      "title" ILIKE E'%[test2%' OR
      "title" ILIKE E'%[test3%' OR
      "title" ILIKE E'%[test4%' OR
      "title" ILIKE E'%[test5%' OR
      "title" ILIKE E'%[test6%' OR
      "title" ILIKE E'%[test7%' OR
      "title" ILIKE E'%[test8%' OR
      "title" ILIKE E'%[test9%' OR
      "title" ILIKE E'%[te\u034Fst%' OR
      "title" ILIKE E'%[model pending%' OR
      "title" ILIKE E'%[model\tpending%' OR
      "title" ILIKE E'%[model-pending%' OR
      "title" ILIKE E'%[model\\_pending%' OR
      "title" ILIKE E'%[model.pending%' OR
      "title" ILIKE E'%[model|pending%' OR
      "title" ILIKE E'%[model/pending%' OR
      "title" ILIKE E'%[model\\\\pending%' OR
      "title" ILIKE E'%[model:pending%' OR
      "title" ILIKE E'%[model;pending%' OR
      "title" ILIKE E'%[model\u00A0pending%' OR
      "title" ILIKE E'%[model\u200Bpending%' OR
      "title" ILIKE E'%[model  pending%' OR
      "title" ILIKE E'%[model - pending%' OR
      "title" ILIKE E'%[model--pending%' OR
      "title" ILIKE E'%[model\t pending%' OR
      "title" ILIKE E'%[model \tpending%' OR
      "title" ILIKE E'%[model\u00A0 pending%' OR
      "title" ILIKE E'%[model \u00A0pending%' OR
      "title" ILIKE E'%[model- pending%' OR
      "title" ILIKE E'%[model -pending%' OR
      "title" ILIKE E'%[model \\_ pending%' OR
      "title" ILIKE E'%[model\\_\\_pending%' OR
      "title" ILIKE E'%[model..pending%' OR
      "title" ILIKE E'%[model::pending%' OR
      "title" ILIKE E'%[model||pending%' OR
      "title" ILIKE E'%[model//pending%' OR
      "title" ILIKE E'%[model\\\\\\\\pending%' OR
      "title" ILIKE E'%[model\u200B pending%' OR
      "title" ILIKE E'%[model \u200Bpending%' OR
      "title" ILIKE E'%[model  -  pending%' OR
      "title" ILIKE E'%[model -  pending%' OR
      "title" ILIKE E'%[model  - pending%' OR
      "title" ILIKE E'%[modelpending%' OR
      "title" ILIKE E'%[ model pending%' OR
      "title" ILIKE E'%\uFF3B\uFF4D\uFF4F\uFF44\uFF45\uFF4C\u3000\uFF50\uFF45\uFF4E\uFF44\uFF49\uFF4E\uFF47%' OR
      "title" ILIKE E'%[model p\u200Bending%' OR
      "title" ILIKE E'%[model pe\u200Bnding%' OR
      "title" ILIKE E'%[model pen\u200Bding%' OR
      "title" ILIKE E'%[model pend\u200Bing%' OR
      "title" ILIKE E'%[model pendi\u200Bng%' OR
      "title" ILIKE E'%[model pendin\u200Bg%' OR
      "title" ILIKE E'%[m\u200Bodel pending%' OR
      "title" ILIKE E'%[mo\u200Bdel pending%' OR
      "title" ILIKE E'%[mod\u200Bel pending%' OR
      "title" ILIKE E'%[mode\u200Bl pending%' OR
      "title" ILIKE E'%[model pen\u034Fding%' OR
      "title" ILIKE E'%[model unconfirmed%' OR
      "title" ILIKE E'%[model\tunconfirmed%' OR
      "title" ILIKE E'%[model-unconfirmed%' OR
      "title" ILIKE E'%[model\\_unconfirmed%' OR
      "title" ILIKE E'%[model.unconfirmed%' OR
      "title" ILIKE E'%[model|unconfirmed%' OR
      "title" ILIKE E'%[model/unconfirmed%' OR
      "title" ILIKE E'%[model\\\\unconfirmed%' OR
      "title" ILIKE E'%[model:unconfirmed%' OR
      "title" ILIKE E'%[model;unconfirmed%' OR
      "title" ILIKE E'%[model\u00A0unconfirmed%' OR
      "title" ILIKE E'%[model\u200Bunconfirmed%' OR
      "title" ILIKE E'%[model  unconfirmed%' OR
      "title" ILIKE E'%[model - unconfirmed%' OR
      "title" ILIKE E'%[model--unconfirmed%' OR
      "title" ILIKE E'%[model\t unconfirmed%' OR
      "title" ILIKE E'%[model \tunconfirmed%' OR
      "title" ILIKE E'%[model\u00A0 unconfirmed%' OR
      "title" ILIKE E'%[model \u00A0unconfirmed%' OR
      "title" ILIKE E'%[model- unconfirmed%' OR
      "title" ILIKE E'%[model -unconfirmed%' OR
      "title" ILIKE E'%[model \\_ unconfirmed%' OR
      "title" ILIKE E'%[model\\_\\_unconfirmed%' OR
      "title" ILIKE E'%[model..unconfirmed%' OR
      "title" ILIKE E'%[model::unconfirmed%' OR
      "title" ILIKE E'%[model||unconfirmed%' OR
      "title" ILIKE E'%[model//unconfirmed%' OR
      "title" ILIKE E'%[model\\\\\\\\unconfirmed%' OR
      "title" ILIKE E'%[model\u200B unconfirmed%' OR
      "title" ILIKE E'%[model \u200Bunconfirmed%' OR
      "title" ILIKE E'%[model  -  unconfirmed%' OR
      "title" ILIKE E'%[model -  unconfirmed%' OR
      "title" ILIKE E'%[model  - unconfirmed%' OR
      "title" ILIKE E'%[modelunconfirmed%' OR
      "title" ILIKE E'%[ model unconfirmed%' OR
      "title" ILIKE E'%\uFF3B\uFF4D\uFF4F\uFF44\uFF45\uFF4C\u3000\uFF55\uFF4E\uFF43\uFF4F\uFF4E\uFF46\uFF49\uFF52\uFF4D\uFF45\uFF44%' OR
      "title" ILIKE E'%[model u\u200Bnconfirmed%' OR
      "title" ILIKE E'%[model un\u200Bconfirmed%' OR
      "title" ILIKE E'%[model unc\u200Bonfirmed%' OR
      "title" ILIKE E'%[model unco\u200Bnfirmed%' OR
      "title" ILIKE E'%[model uncon\u200Bfirmed%' OR
      "title" ILIKE E'%[model unconf\u200Birmed%' OR
      "title" ILIKE E'%[model unconfi\u200Brmed%' OR
      "title" ILIKE E'%[model unconfir\u200Bmed%' OR
      "title" ILIKE E'%[model unconfirm\u200Bed%' OR
      "title" ILIKE E'%[model unconfirme\u200Bd%' OR
      "title" ILIKE E'%[m\u200Bodel unconfirmed%' OR
      "title" ILIKE E'%[mo\u200Bdel unconfirmed%' OR
      "title" ILIKE E'%[mod\u200Bel unconfirmed%' OR
      "title" ILIKE E'%[mode\u200Bl unconfirmed%' OR
      "title" ILIKE E'qa rerun%' OR
      "title" ILIKE E'% qa rerun%' OR
      "title" ILIKE E'q a rerun%' OR
      "title" ILIKE E'qa\u200Brerun%' OR
      "title" ILIKE E'qa lifecycle%' OR
      "title" ILIKE E'% qa lifecycle%' OR
      "title" ILIKE E'q a lifecycle%' OR
      "title" ILIKE E'qa\u200Blifecycle%' OR
      "title" ILIKE E'qa fixture%' OR
      "title" ILIKE E'% qa fixture%' OR
      "title" ILIKE E'q a fixture%' OR
      "title" ILIKE E'qa\u200Bfixture%' OR
      "title" ILIKE E'qa regression%' OR
      "title" ILIKE E'% qa regression%' OR
      "title" ILIKE E'q a regression%' OR
      "title" ILIKE E'qa\u200Bregression%' OR
      "title" ILIKE E'qa e2e%' OR
      "title" ILIKE E'% qa e2e%' OR
      "title" ILIKE E'q a e2e%' OR
      "title" ILIKE E'qa\u200Be2e%' OR
      "title" ILIKE E'qa seeded%' OR
      "title" ILIKE E'% qa seeded%' OR
      "title" ILIKE E'q a seeded%' OR
      "title" ILIKE E'qa\u200Bseeded%' OR
      "title" ILIKE E'qa edited%' OR
      "title" ILIKE E'% qa edited%' OR
      "title" ILIKE E'q a edited%' OR
      "title" ILIKE E'qa\u200Bedited%' OR
      "title" ILIKE E'qa c2l%' OR
      "title" ILIKE E'% qa c2l%' OR
      "title" ILIKE E'q a c2l%' OR
      "title" ILIKE E'qa\u200Bc2l%' OR
      "title" ILIKE E'qa smoke-test%' OR
      "title" ILIKE E'% qa smoke-test%' OR
      "title" ILIKE E'q a smoke-test%' OR
      "title" ILIKE E'qa\u200Bsmoke-test%' OR
      "title" ILIKE E'qa test-run%' OR
      "title" ILIKE E'% qa test-run%' OR
      "title" ILIKE E'q a test-run%' OR
      "title" ILIKE E'qa\u200Btest-run%' OR
      "title" ILIKE E'qa verification-run%' OR
      "title" ILIKE E'% qa verification-run%' OR
      "title" ILIKE E'q a verification-run%' OR
      "title" ILIKE E'qa\u200Bverification-run%' OR
      "title" ILIKE E'qa smoke%' OR
      "title" ILIKE E'% qa smoke%' OR
      "title" ILIKE E'q a smoke%' OR
      "title" ILIKE E'qa\u200Bsmoke%' OR
      "title" ILIKE E'qa dummy%' OR
      "title" ILIKE E'% qa dummy%' OR
      "title" ILIKE E'q a dummy%' OR
      "title" ILIKE E'qa\u200Bdummy%' OR
      "title" ILIKE E'qa placeholder%' OR
      "title" ILIKE E'% qa placeholder%' OR
      "title" ILIKE E'q a placeholder%' OR
      "title" ILIKE E'qa\u200Bplaceholder%' OR
      "title" ILIKE E'qa automation%' OR
      "title" ILIKE E'% qa automation%' OR
      "title" ILIKE E'q a automation%' OR
      "title" ILIKE E'qa\u200Bautomation%' OR
      "title" ILIKE E'qa uat%' OR
      "title" ILIKE E'% qa uat%' OR
      "title" ILIKE E'q a uat%' OR
      "title" ILIKE E'qa\u200Buat%' OR
      "title" ILIKE E'qa sandbox%' OR
      "title" ILIKE E'% qa sandbox%' OR
      "title" ILIKE E'q a sandbox%' OR
      "title" ILIKE E'qa\u200Bsandbox%' OR
      "title" ILIKE E'qa internal%' OR
      "title" ILIKE E'% qa internal%' OR
      "title" ILIKE E'q a internal%' OR
      "title" ILIKE E'qa\u200Binternal%' OR
      "title" ILIKE E'qa playwright%' OR
      "title" ILIKE E'% qa playwright%' OR
      "title" ILIKE E'q a playwright%' OR
      "title" ILIKE E'qa\u200Bplaywright%' OR
      "title" ILIKE E'qa staging%' OR
      "title" ILIKE E'% qa staging%' OR
      "title" ILIKE E'q a staging%' OR
      "title" ILIKE E'qa\u200Bstaging%' OR
      "title" ILIKE E'qa temp %' OR
      "title" ILIKE E'qa temp-%' OR
      "title" ILIKE E'qa temps %' OR
      "title" ILIKE E'% qa temp %' OR
      "title" ILIKE E'q a temp %' OR
      "title" ILIKE E'qa\u200Btemp %' OR
      "title" ILIKE E'qa delete %' OR
      "title" ILIKE E'qa delete-%' OR
      "title" ILIKE E'qa deletes %' OR
      "title" ILIKE E'% qa delete %' OR
      "title" ILIKE E'q a delete %' OR
      "title" ILIKE E'qa\u200Bdelete %' OR
      "title" ILIKE E'qa sample %' OR
      "title" ILIKE E'qa sample-%' OR
      "title" ILIKE E'qa samples %' OR
      "title" ILIKE E'% qa sample %' OR
      "title" ILIKE E'q a sample %' OR
      "title" ILIKE E'qa\u200Bsample %' OR
      "title" ILIKE E'%test test%' OR
      "title" ILIKE E'%test\ttest%' OR
      "title" ILIKE E'%test-test%' OR
      "title" ILIKE E'%test\\_test%' OR
      "title" ILIKE E'%test.test%' OR
      "title" ILIKE E'%test|test%' OR
      "title" ILIKE E'%test/test%' OR
      "title" ILIKE E'%test\\\\test%' OR
      "title" ILIKE E'%test:test%' OR
      "title" ILIKE E'%test;test%' OR
      "title" ILIKE E'%test\u00A0test%' OR
      "title" ILIKE E'%test\u200Btest%' OR
      "title" ILIKE E'%private event%' OR
      "title" ILIKE E'%private\tevent%' OR
      "title" ILIKE E'%private-event%' OR
      "title" ILIKE E'%private\\_event%' OR
      "title" ILIKE E'%private.event%' OR
      "title" ILIKE E'%private|event%' OR
      "title" ILIKE E'%private/event%' OR
      "title" ILIKE E'%private\\\\event%' OR
      "title" ILIKE E'%private:event%' OR
      "title" ILIKE E'%private;event%' OR
      "title" ILIKE E'%private\u00A0event%' OR
      "title" ILIKE E'%private\u200Bevent%' OR
      "title" ILIKE E'%private party%' OR
      "title" ILIKE E'%private\tparty%' OR
      "title" ILIKE E'%private-party%' OR
      "title" ILIKE E'%private\\_party%' OR
      "title" ILIKE E'%private.party%' OR
      "title" ILIKE E'%private|party%' OR
      "title" ILIKE E'%private/party%' OR
      "title" ILIKE E'%private\\\\party%' OR
      "title" ILIKE E'%private:party%' OR
      "title" ILIKE E'%private;party%' OR
      "title" ILIKE E'%private\u00A0party%' OR
      "title" ILIKE E'%private\u200Bparty%' OR
      "title" ILIKE E'%private parties%' OR
      "title" ILIKE E'%private\tparties%' OR
      "title" ILIKE E'%private-parties%' OR
      "title" ILIKE E'%private\\_parties%' OR
      "title" ILIKE E'%private.parties%' OR
      "title" ILIKE E'%private|parties%' OR
      "title" ILIKE E'%private/parties%' OR
      "title" ILIKE E'%private\\\\parties%' OR
      "title" ILIKE E'%private:parties%' OR
      "title" ILIKE E'%private;parties%' OR
      "title" ILIKE E'%private\u00A0parties%' OR
      "title" ILIKE E'%private\u200Bparties%' OR
      "title" ILIKE E'%private function%' OR
      "title" ILIKE E'%private\tfunction%' OR
      "title" ILIKE E'%private-function%' OR
      "title" ILIKE E'%private\\_function%' OR
      "title" ILIKE E'%private.function%' OR
      "title" ILIKE E'%private|function%' OR
      "title" ILIKE E'%private/function%' OR
      "title" ILIKE E'%private\\\\function%' OR
      "title" ILIKE E'%private:function%' OR
      "title" ILIKE E'%private;function%' OR
      "title" ILIKE E'%private\u00A0function%' OR
      "title" ILIKE E'%private\u200Bfunction%' OR
      "title" ILIKE E'%private gathering%' OR
      "title" ILIKE E'%private\tgathering%' OR
      "title" ILIKE E'%private-gathering%' OR
      "title" ILIKE E'%private\\_gathering%' OR
      "title" ILIKE E'%private.gathering%' OR
      "title" ILIKE E'%private|gathering%' OR
      "title" ILIKE E'%private/gathering%' OR
      "title" ILIKE E'%private\\\\gathering%' OR
      "title" ILIKE E'%private:gathering%' OR
      "title" ILIKE E'%private;gathering%' OR
      "title" ILIKE E'%private\u00A0gathering%' OR
      "title" ILIKE E'%private\u200Bgathering%' OR
      "title" ILIKE E'%invite only%' OR
      "title" ILIKE E'%invite\tonly%' OR
      "title" ILIKE E'%invite-only%' OR
      "title" ILIKE E'%invite\\_only%' OR
      "title" ILIKE E'%invite.only%' OR
      "title" ILIKE E'%invite|only%' OR
      "title" ILIKE E'%invite/only%' OR
      "title" ILIKE E'%invite\\\\only%' OR
      "title" ILIKE E'%invite:only%' OR
      "title" ILIKE E'%invite;only%' OR
      "title" ILIKE E'%invite\u00A0only%' OR
      "title" ILIKE E'%invite\u200Bonly%' OR
      "title" ILIKE E'%invites only%' OR
      "title" ILIKE E'%invites\tonly%' OR
      "title" ILIKE E'%invites-only%' OR
      "title" ILIKE E'%invites\\_only%' OR
      "title" ILIKE E'%invites.only%' OR
      "title" ILIKE E'%invites|only%' OR
      "title" ILIKE E'%invites/only%' OR
      "title" ILIKE E'%invites\\\\only%' OR
      "title" ILIKE E'%invites:only%' OR
      "title" ILIKE E'%invites;only%' OR
      "title" ILIKE E'%invites\u00A0only%' OR
      "title" ILIKE E'%invites\u200Bonly%' OR
      "title" ILIKE E'%invitation only%' OR
      "title" ILIKE E'%invitation\tonly%' OR
      "title" ILIKE E'%invitation-only%' OR
      "title" ILIKE E'%invitation\\_only%' OR
      "title" ILIKE E'%invitation.only%' OR
      "title" ILIKE E'%invitation|only%' OR
      "title" ILIKE E'%invitation/only%' OR
      "title" ILIKE E'%invitation\\\\only%' OR
      "title" ILIKE E'%invitation:only%' OR
      "title" ILIKE E'%invitation;only%' OR
      "title" ILIKE E'%invitation\u00A0only%' OR
      "title" ILIKE E'%invitation\u200Bonly%' OR
      "title" ILIKE E'%by invitation%' OR
      "title" ILIKE E'%by\tinvitation%' OR
      "title" ILIKE E'%by-invitation%' OR
      "title" ILIKE E'%by\\_invitation%' OR
      "title" ILIKE E'%by.invitation%' OR
      "title" ILIKE E'%by|invitation%' OR
      "title" ILIKE E'%by/invitation%' OR
      "title" ILIKE E'%by\\\\invitation%' OR
      "title" ILIKE E'%by:invitation%' OR
      "title" ILIKE E'%by;invitation%' OR
      "title" ILIKE E'%by\u00A0invitation%' OR
      "title" ILIKE E'%by\u200Binvitation%' OR
      "title" ILIKE E'%graduation dinner%' OR
      "title" ILIKE E'%graduation\tdinner%' OR
      "title" ILIKE E'%graduation-dinner%' OR
      "title" ILIKE E'%graduation\\_dinner%' OR
      "title" ILIKE E'%graduation.dinner%' OR
      "title" ILIKE E'%graduation|dinner%' OR
      "title" ILIKE E'%graduation/dinner%' OR
      "title" ILIKE E'%graduation\\\\dinner%' OR
      "title" ILIKE E'%graduation:dinner%' OR
      "title" ILIKE E'%graduation;dinner%' OR
      "title" ILIKE E'%graduation\u00A0dinner%' OR
      "title" ILIKE E'%graduation\u200Bdinner%' OR
      "title" ILIKE E'%graduation ball%' OR
      "title" ILIKE E'%graduation\tball%' OR
      "title" ILIKE E'%graduation-ball%' OR
      "title" ILIKE E'%graduation\\_ball%' OR
      "title" ILIKE E'%graduation.ball%' OR
      "title" ILIKE E'%graduation|ball%' OR
      "title" ILIKE E'%graduation/ball%' OR
      "title" ILIKE E'%graduation\\\\ball%' OR
      "title" ILIKE E'%graduation:ball%' OR
      "title" ILIKE E'%graduation;ball%' OR
      "title" ILIKE E'%graduation\u00A0ball%' OR
      "title" ILIKE E'%graduation\u200Bball%' OR
      "title" ILIKE E'%school formal%' OR
      "title" ILIKE E'%school\tformal%' OR
      "title" ILIKE E'%school-formal%' OR
      "title" ILIKE E'%school\\_formal%' OR
      "title" ILIKE E'%school.formal%' OR
      "title" ILIKE E'%school|formal%' OR
      "title" ILIKE E'%school/formal%' OR
      "title" ILIKE E'%school\\\\formal%' OR
      "title" ILIKE E'%school:formal%' OR
      "title" ILIKE E'%school;formal%' OR
      "title" ILIKE E'%school\u00A0formal%' OR
      "title" ILIKE E'%school\u200Bformal%' OR
      "title" ILIKE E'%\uFF54\uFF45\uFF53\uFF54\u3000\uFF54\uFF45\uFF53\uFF54%' OR
      "title" ILIKE E'%\uFF50\uFF52\uFF49\uFF56\uFF41\uFF54\uFF45\u3000\uFF45\uFF56\uFF45\uFF4E\uFF54%' OR
      "title" ILIKE E'%\uFF50\uFF52\uFF49\uFF56\uFF41\uFF54\uFF45\u3000\uFF50\uFF41\uFF52\uFF54\uFF59%' OR
      "title" ILIKE E'%\uFF49\uFF4E\uFF56\uFF49\uFF54\uFF45\u3000\uFF4F\uFF4E\uFF4C\uFF59%' OR
      "title" ILIKE E'%\uFF49\uFF4E\uFF56\uFF49\uFF54\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF4F\uFF4E\uFF4C\uFF59%' OR
      "title" ILIKE E'%\uFF53\uFF43\uFF48\uFF4F\uFF4F\uFF4C\u3000\uFF46\uFF4F\uFF52\uFF4D\uFF41\uFF4C%' OR
      "title" ILIKE E'%\uFF47\uFF52\uFF41\uFF44\uFF55\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF44\uFF49\uFF4E\uFF4E\uFF45\uFF52%' OR
      "title" ILIKE E'%\uFF47\uFF52\uFF41\uFF44\uFF55\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF42\uFF41\uFF4C\uFF4C%' OR
      "title" ILIKE E'\uFF54\uFF45\uFF53\uFF54\u3000%' OR
      "title" ILIKE E'\uFF51\uFF41\u3000\uFF54\uFF45\uFF53\uFF54%'
 );
SELECT count(*) AS local_title_mismatches FROM "LocalListing"
 WHERE "heldBackByTitle" <> (
      "title" ILIKE E'test %' OR
      "title" ILIKE E'qa test %' OR
      "title" ILIKE E'test\t%' OR
      "title" ILIKE E'qa\ttest\t%' OR
      "title" ILIKE E'test\\_%' OR
      "title" ILIKE E'qa\\_test\\_%' OR
      "title" ILIKE E'test-%' OR
      "title" ILIKE E'qa-test-%' OR
      "title" ILIKE E'test:%' OR
      "title" ILIKE E'qa:test:%' OR
      "title" ILIKE E'test.%' OR
      "title" ILIKE E'qa.test.%' OR
      "title" ILIKE E'test|%' OR
      "title" ILIKE E'qa|test|%' OR
      "title" ILIKE E'test/%' OR
      "title" ILIKE E'qa/test/%' OR
      "title" ILIKE E'test(%' OR
      "title" ILIKE E'qa(test(%' OR
      "title" ILIKE E'test)%' OR
      "title" ILIKE E'qa)test)%' OR
      "title" ILIKE E'test\u00A0%' OR
      "title" ILIKE E'qa\u00A0test\u00A0%' OR
      "title" ILIKE E'test\u2014%' OR
      "title" ILIKE E'qa\u2014test\u2014%' OR
      "title" ILIKE E'test\u2013%' OR
      "title" ILIKE E'qa\u2013test\u2013%' OR
      "title" ILIKE E'test  %' OR
      "title" ILIKE E'qa  test  %' OR
      "title" ILIKE E'test - %' OR
      "title" ILIKE E'qa - test - %' OR
      "title" ILIKE E'qa test %' OR
      "title" ILIKE E'qa test\t%' OR
      "title" ILIKE E'qa test\\_%' OR
      "title" ILIKE E'qa test-%' OR
      "title" ILIKE E'qa test:%' OR
      "title" ILIKE E'qa test.%' OR
      "title" ILIKE E'qa test|%' OR
      "title" ILIKE E'qa test/%' OR
      "title" ILIKE E'qa test(%' OR
      "title" ILIKE E'qa test)%' OR
      "title" ILIKE E'qa test\u00A0%' OR
      "title" ILIKE E'qa test\u2014%' OR
      "title" ILIKE E'qa test\u2013%' OR
      "title" ILIKE E'qa test  %' OR
      "title" ILIKE E'qa test - %' OR
      "title" ILIKE E'qa test \u2014%' OR
      "title" ILIKE E'qa test \u2013%' OR
      "title" ILIKE E'test \u2014%' OR
      "title" ILIKE E'test \u2013%' OR
      "title" ILIKE E' test %' OR
      "title" ILIKE E' qa test%' OR
      "title" ILIKE E'  test %' OR
      "title" ILIKE E'  qa test%' OR
      "title" ILIKE E'\ttest %' OR
      "title" ILIKE E'\tqa test%' OR
      "title" ILIKE E'\u00A0test %' OR
      "title" ILIKE E'\u00A0qa test%' OR
      lower("title") = lower(E'test') OR
      lower("title") = lower(E'qa test') OR
      "title" ILIKE E'%[qa %' OR
      "title" ILIKE E'%[qa\t%' OR
      "title" ILIKE E'%[qa\n%' OR
      "title" ILIKE E'%[qa\r%' OR
      "title" ILIKE E'%[qa\\_%' OR
      "title" ILIKE E'%[qa-%' OR
      "title" ILIKE E'%[qa:%' OR
      "title" ILIKE E'%[qa.%' OR
      "title" ILIKE E'%[qa|%' OR
      "title" ILIKE E'%[qa/%' OR
      "title" ILIKE E'%[qa\\\\%' OR
      "title" ILIKE E'%[qa(%' OR
      "title" ILIKE E'%[qa)%' OR
      "title" ILIKE E'%[qa]%' OR
      "title" ILIKE E'%[qa,%' OR
      "title" ILIKE E'%[qa;%' OR
      "title" ILIKE E'%[qa!%' OR
      "title" ILIKE E'%[qa?%' OR
      "title" ILIKE E'%[qa\u00A0%' OR
      "title" ILIKE E'%[qa\u2014%' OR
      "title" ILIKE E'%[qa\u2013%' OR
      "title" ILIKE E'%[qa\u200B%' OR
      "title" ILIKE E'%[qa' OR
      "title" ILIKE E'%[qagig%' OR
      "title" ILIKE E'%[qaevent%' OR
      "title" ILIKE E'%[qashow%' OR
      "title" ILIKE E'%[qanight%' OR
      "title" ILIKE E'%[qalisting%' OR
      "title" ILIKE E'%[ qa]%' OR
      "title" ILIKE E'%[ qa %' OR
      "title" ILIKE E'%[ qa-%' OR
      "title" ILIKE E'%[ qa:%' OR
      "title" ILIKE E'%\uFF3B\uFF51\uFF41\uFF3D%' OR
      "title" ILIKE E'%\uFF3B\uFF51\uFF41\u3000%' OR
      "title" ILIKE E'%[test %' OR
      "title" ILIKE E'%[test\t%' OR
      "title" ILIKE E'%[test\n%' OR
      "title" ILIKE E'%[test\r%' OR
      "title" ILIKE E'%[test\\_%' OR
      "title" ILIKE E'%[test-%' OR
      "title" ILIKE E'%[test:%' OR
      "title" ILIKE E'%[test.%' OR
      "title" ILIKE E'%[test|%' OR
      "title" ILIKE E'%[test/%' OR
      "title" ILIKE E'%[test\\\\%' OR
      "title" ILIKE E'%[test(%' OR
      "title" ILIKE E'%[test)%' OR
      "title" ILIKE E'%[test]%' OR
      "title" ILIKE E'%[test,%' OR
      "title" ILIKE E'%[test;%' OR
      "title" ILIKE E'%[test!%' OR
      "title" ILIKE E'%[test?%' OR
      "title" ILIKE E'%[test\u00A0%' OR
      "title" ILIKE E'%[test\u2014%' OR
      "title" ILIKE E'%[test\u2013%' OR
      "title" ILIKE E'%[test\u200B%' OR
      "title" ILIKE E'%[test' OR
      "title" ILIKE E'%[testgig%' OR
      "title" ILIKE E'%[testevent%' OR
      "title" ILIKE E'%[testshow%' OR
      "title" ILIKE E'%[testnight%' OR
      "title" ILIKE E'%[testlisting%' OR
      "title" ILIKE E'%[ test]%' OR
      "title" ILIKE E'%[ test %' OR
      "title" ILIKE E'%[ test-%' OR
      "title" ILIKE E'%[ test:%' OR
      "title" ILIKE E'%\uFF3B\uFF54\uFF45\uFF53\uFF54\uFF3D%' OR
      "title" ILIKE E'%\uFF3B\uFF54\uFF45\uFF53\uFF54\u3000%' OR
      "title" ILIKE E'%[test0%' OR
      "title" ILIKE E'%[test1%' OR
      "title" ILIKE E'%[test2%' OR
      "title" ILIKE E'%[test3%' OR
      "title" ILIKE E'%[test4%' OR
      "title" ILIKE E'%[test5%' OR
      "title" ILIKE E'%[test6%' OR
      "title" ILIKE E'%[test7%' OR
      "title" ILIKE E'%[test8%' OR
      "title" ILIKE E'%[test9%' OR
      "title" ILIKE E'%[te\u034Fst%' OR
      "title" ILIKE E'%[model pending%' OR
      "title" ILIKE E'%[model\tpending%' OR
      "title" ILIKE E'%[model-pending%' OR
      "title" ILIKE E'%[model\\_pending%' OR
      "title" ILIKE E'%[model.pending%' OR
      "title" ILIKE E'%[model|pending%' OR
      "title" ILIKE E'%[model/pending%' OR
      "title" ILIKE E'%[model\\\\pending%' OR
      "title" ILIKE E'%[model:pending%' OR
      "title" ILIKE E'%[model;pending%' OR
      "title" ILIKE E'%[model\u00A0pending%' OR
      "title" ILIKE E'%[model\u200Bpending%' OR
      "title" ILIKE E'%[model  pending%' OR
      "title" ILIKE E'%[model - pending%' OR
      "title" ILIKE E'%[model--pending%' OR
      "title" ILIKE E'%[model\t pending%' OR
      "title" ILIKE E'%[model \tpending%' OR
      "title" ILIKE E'%[model\u00A0 pending%' OR
      "title" ILIKE E'%[model \u00A0pending%' OR
      "title" ILIKE E'%[model- pending%' OR
      "title" ILIKE E'%[model -pending%' OR
      "title" ILIKE E'%[model \\_ pending%' OR
      "title" ILIKE E'%[model\\_\\_pending%' OR
      "title" ILIKE E'%[model..pending%' OR
      "title" ILIKE E'%[model::pending%' OR
      "title" ILIKE E'%[model||pending%' OR
      "title" ILIKE E'%[model//pending%' OR
      "title" ILIKE E'%[model\\\\\\\\pending%' OR
      "title" ILIKE E'%[model\u200B pending%' OR
      "title" ILIKE E'%[model \u200Bpending%' OR
      "title" ILIKE E'%[model  -  pending%' OR
      "title" ILIKE E'%[model -  pending%' OR
      "title" ILIKE E'%[model  - pending%' OR
      "title" ILIKE E'%[modelpending%' OR
      "title" ILIKE E'%[ model pending%' OR
      "title" ILIKE E'%\uFF3B\uFF4D\uFF4F\uFF44\uFF45\uFF4C\u3000\uFF50\uFF45\uFF4E\uFF44\uFF49\uFF4E\uFF47%' OR
      "title" ILIKE E'%[model p\u200Bending%' OR
      "title" ILIKE E'%[model pe\u200Bnding%' OR
      "title" ILIKE E'%[model pen\u200Bding%' OR
      "title" ILIKE E'%[model pend\u200Bing%' OR
      "title" ILIKE E'%[model pendi\u200Bng%' OR
      "title" ILIKE E'%[model pendin\u200Bg%' OR
      "title" ILIKE E'%[m\u200Bodel pending%' OR
      "title" ILIKE E'%[mo\u200Bdel pending%' OR
      "title" ILIKE E'%[mod\u200Bel pending%' OR
      "title" ILIKE E'%[mode\u200Bl pending%' OR
      "title" ILIKE E'%[model pen\u034Fding%' OR
      "title" ILIKE E'%[model unconfirmed%' OR
      "title" ILIKE E'%[model\tunconfirmed%' OR
      "title" ILIKE E'%[model-unconfirmed%' OR
      "title" ILIKE E'%[model\\_unconfirmed%' OR
      "title" ILIKE E'%[model.unconfirmed%' OR
      "title" ILIKE E'%[model|unconfirmed%' OR
      "title" ILIKE E'%[model/unconfirmed%' OR
      "title" ILIKE E'%[model\\\\unconfirmed%' OR
      "title" ILIKE E'%[model:unconfirmed%' OR
      "title" ILIKE E'%[model;unconfirmed%' OR
      "title" ILIKE E'%[model\u00A0unconfirmed%' OR
      "title" ILIKE E'%[model\u200Bunconfirmed%' OR
      "title" ILIKE E'%[model  unconfirmed%' OR
      "title" ILIKE E'%[model - unconfirmed%' OR
      "title" ILIKE E'%[model--unconfirmed%' OR
      "title" ILIKE E'%[model\t unconfirmed%' OR
      "title" ILIKE E'%[model \tunconfirmed%' OR
      "title" ILIKE E'%[model\u00A0 unconfirmed%' OR
      "title" ILIKE E'%[model \u00A0unconfirmed%' OR
      "title" ILIKE E'%[model- unconfirmed%' OR
      "title" ILIKE E'%[model -unconfirmed%' OR
      "title" ILIKE E'%[model \\_ unconfirmed%' OR
      "title" ILIKE E'%[model\\_\\_unconfirmed%' OR
      "title" ILIKE E'%[model..unconfirmed%' OR
      "title" ILIKE E'%[model::unconfirmed%' OR
      "title" ILIKE E'%[model||unconfirmed%' OR
      "title" ILIKE E'%[model//unconfirmed%' OR
      "title" ILIKE E'%[model\\\\\\\\unconfirmed%' OR
      "title" ILIKE E'%[model\u200B unconfirmed%' OR
      "title" ILIKE E'%[model \u200Bunconfirmed%' OR
      "title" ILIKE E'%[model  -  unconfirmed%' OR
      "title" ILIKE E'%[model -  unconfirmed%' OR
      "title" ILIKE E'%[model  - unconfirmed%' OR
      "title" ILIKE E'%[modelunconfirmed%' OR
      "title" ILIKE E'%[ model unconfirmed%' OR
      "title" ILIKE E'%\uFF3B\uFF4D\uFF4F\uFF44\uFF45\uFF4C\u3000\uFF55\uFF4E\uFF43\uFF4F\uFF4E\uFF46\uFF49\uFF52\uFF4D\uFF45\uFF44%' OR
      "title" ILIKE E'%[model u\u200Bnconfirmed%' OR
      "title" ILIKE E'%[model un\u200Bconfirmed%' OR
      "title" ILIKE E'%[model unc\u200Bonfirmed%' OR
      "title" ILIKE E'%[model unco\u200Bnfirmed%' OR
      "title" ILIKE E'%[model uncon\u200Bfirmed%' OR
      "title" ILIKE E'%[model unconf\u200Birmed%' OR
      "title" ILIKE E'%[model unconfi\u200Brmed%' OR
      "title" ILIKE E'%[model unconfir\u200Bmed%' OR
      "title" ILIKE E'%[model unconfirm\u200Bed%' OR
      "title" ILIKE E'%[model unconfirme\u200Bd%' OR
      "title" ILIKE E'%[m\u200Bodel unconfirmed%' OR
      "title" ILIKE E'%[mo\u200Bdel unconfirmed%' OR
      "title" ILIKE E'%[mod\u200Bel unconfirmed%' OR
      "title" ILIKE E'%[mode\u200Bl unconfirmed%' OR
      "title" ILIKE E'qa rerun%' OR
      "title" ILIKE E'% qa rerun%' OR
      "title" ILIKE E'q a rerun%' OR
      "title" ILIKE E'qa\u200Brerun%' OR
      "title" ILIKE E'qa lifecycle%' OR
      "title" ILIKE E'% qa lifecycle%' OR
      "title" ILIKE E'q a lifecycle%' OR
      "title" ILIKE E'qa\u200Blifecycle%' OR
      "title" ILIKE E'qa fixture%' OR
      "title" ILIKE E'% qa fixture%' OR
      "title" ILIKE E'q a fixture%' OR
      "title" ILIKE E'qa\u200Bfixture%' OR
      "title" ILIKE E'qa regression%' OR
      "title" ILIKE E'% qa regression%' OR
      "title" ILIKE E'q a regression%' OR
      "title" ILIKE E'qa\u200Bregression%' OR
      "title" ILIKE E'qa e2e%' OR
      "title" ILIKE E'% qa e2e%' OR
      "title" ILIKE E'q a e2e%' OR
      "title" ILIKE E'qa\u200Be2e%' OR
      "title" ILIKE E'qa seeded%' OR
      "title" ILIKE E'% qa seeded%' OR
      "title" ILIKE E'q a seeded%' OR
      "title" ILIKE E'qa\u200Bseeded%' OR
      "title" ILIKE E'qa edited%' OR
      "title" ILIKE E'% qa edited%' OR
      "title" ILIKE E'q a edited%' OR
      "title" ILIKE E'qa\u200Bedited%' OR
      "title" ILIKE E'qa c2l%' OR
      "title" ILIKE E'% qa c2l%' OR
      "title" ILIKE E'q a c2l%' OR
      "title" ILIKE E'qa\u200Bc2l%' OR
      "title" ILIKE E'qa smoke-test%' OR
      "title" ILIKE E'% qa smoke-test%' OR
      "title" ILIKE E'q a smoke-test%' OR
      "title" ILIKE E'qa\u200Bsmoke-test%' OR
      "title" ILIKE E'qa test-run%' OR
      "title" ILIKE E'% qa test-run%' OR
      "title" ILIKE E'q a test-run%' OR
      "title" ILIKE E'qa\u200Btest-run%' OR
      "title" ILIKE E'qa verification-run%' OR
      "title" ILIKE E'% qa verification-run%' OR
      "title" ILIKE E'q a verification-run%' OR
      "title" ILIKE E'qa\u200Bverification-run%' OR
      "title" ILIKE E'qa smoke%' OR
      "title" ILIKE E'% qa smoke%' OR
      "title" ILIKE E'q a smoke%' OR
      "title" ILIKE E'qa\u200Bsmoke%' OR
      "title" ILIKE E'qa dummy%' OR
      "title" ILIKE E'% qa dummy%' OR
      "title" ILIKE E'q a dummy%' OR
      "title" ILIKE E'qa\u200Bdummy%' OR
      "title" ILIKE E'qa placeholder%' OR
      "title" ILIKE E'% qa placeholder%' OR
      "title" ILIKE E'q a placeholder%' OR
      "title" ILIKE E'qa\u200Bplaceholder%' OR
      "title" ILIKE E'qa automation%' OR
      "title" ILIKE E'% qa automation%' OR
      "title" ILIKE E'q a automation%' OR
      "title" ILIKE E'qa\u200Bautomation%' OR
      "title" ILIKE E'qa uat%' OR
      "title" ILIKE E'% qa uat%' OR
      "title" ILIKE E'q a uat%' OR
      "title" ILIKE E'qa\u200Buat%' OR
      "title" ILIKE E'qa sandbox%' OR
      "title" ILIKE E'% qa sandbox%' OR
      "title" ILIKE E'q a sandbox%' OR
      "title" ILIKE E'qa\u200Bsandbox%' OR
      "title" ILIKE E'qa internal%' OR
      "title" ILIKE E'% qa internal%' OR
      "title" ILIKE E'q a internal%' OR
      "title" ILIKE E'qa\u200Binternal%' OR
      "title" ILIKE E'qa playwright%' OR
      "title" ILIKE E'% qa playwright%' OR
      "title" ILIKE E'q a playwright%' OR
      "title" ILIKE E'qa\u200Bplaywright%' OR
      "title" ILIKE E'qa staging%' OR
      "title" ILIKE E'% qa staging%' OR
      "title" ILIKE E'q a staging%' OR
      "title" ILIKE E'qa\u200Bstaging%' OR
      "title" ILIKE E'qa temp %' OR
      "title" ILIKE E'qa temp-%' OR
      "title" ILIKE E'qa temps %' OR
      "title" ILIKE E'% qa temp %' OR
      "title" ILIKE E'q a temp %' OR
      "title" ILIKE E'qa\u200Btemp %' OR
      "title" ILIKE E'qa delete %' OR
      "title" ILIKE E'qa delete-%' OR
      "title" ILIKE E'qa deletes %' OR
      "title" ILIKE E'% qa delete %' OR
      "title" ILIKE E'q a delete %' OR
      "title" ILIKE E'qa\u200Bdelete %' OR
      "title" ILIKE E'qa sample %' OR
      "title" ILIKE E'qa sample-%' OR
      "title" ILIKE E'qa samples %' OR
      "title" ILIKE E'% qa sample %' OR
      "title" ILIKE E'q a sample %' OR
      "title" ILIKE E'qa\u200Bsample %' OR
      "title" ILIKE E'%test test%' OR
      "title" ILIKE E'%test\ttest%' OR
      "title" ILIKE E'%test-test%' OR
      "title" ILIKE E'%test\\_test%' OR
      "title" ILIKE E'%test.test%' OR
      "title" ILIKE E'%test|test%' OR
      "title" ILIKE E'%test/test%' OR
      "title" ILIKE E'%test\\\\test%' OR
      "title" ILIKE E'%test:test%' OR
      "title" ILIKE E'%test;test%' OR
      "title" ILIKE E'%test\u00A0test%' OR
      "title" ILIKE E'%test\u200Btest%' OR
      "title" ILIKE E'%private event%' OR
      "title" ILIKE E'%private\tevent%' OR
      "title" ILIKE E'%private-event%' OR
      "title" ILIKE E'%private\\_event%' OR
      "title" ILIKE E'%private.event%' OR
      "title" ILIKE E'%private|event%' OR
      "title" ILIKE E'%private/event%' OR
      "title" ILIKE E'%private\\\\event%' OR
      "title" ILIKE E'%private:event%' OR
      "title" ILIKE E'%private;event%' OR
      "title" ILIKE E'%private\u00A0event%' OR
      "title" ILIKE E'%private\u200Bevent%' OR
      "title" ILIKE E'%private party%' OR
      "title" ILIKE E'%private\tparty%' OR
      "title" ILIKE E'%private-party%' OR
      "title" ILIKE E'%private\\_party%' OR
      "title" ILIKE E'%private.party%' OR
      "title" ILIKE E'%private|party%' OR
      "title" ILIKE E'%private/party%' OR
      "title" ILIKE E'%private\\\\party%' OR
      "title" ILIKE E'%private:party%' OR
      "title" ILIKE E'%private;party%' OR
      "title" ILIKE E'%private\u00A0party%' OR
      "title" ILIKE E'%private\u200Bparty%' OR
      "title" ILIKE E'%private parties%' OR
      "title" ILIKE E'%private\tparties%' OR
      "title" ILIKE E'%private-parties%' OR
      "title" ILIKE E'%private\\_parties%' OR
      "title" ILIKE E'%private.parties%' OR
      "title" ILIKE E'%private|parties%' OR
      "title" ILIKE E'%private/parties%' OR
      "title" ILIKE E'%private\\\\parties%' OR
      "title" ILIKE E'%private:parties%' OR
      "title" ILIKE E'%private;parties%' OR
      "title" ILIKE E'%private\u00A0parties%' OR
      "title" ILIKE E'%private\u200Bparties%' OR
      "title" ILIKE E'%private function%' OR
      "title" ILIKE E'%private\tfunction%' OR
      "title" ILIKE E'%private-function%' OR
      "title" ILIKE E'%private\\_function%' OR
      "title" ILIKE E'%private.function%' OR
      "title" ILIKE E'%private|function%' OR
      "title" ILIKE E'%private/function%' OR
      "title" ILIKE E'%private\\\\function%' OR
      "title" ILIKE E'%private:function%' OR
      "title" ILIKE E'%private;function%' OR
      "title" ILIKE E'%private\u00A0function%' OR
      "title" ILIKE E'%private\u200Bfunction%' OR
      "title" ILIKE E'%private gathering%' OR
      "title" ILIKE E'%private\tgathering%' OR
      "title" ILIKE E'%private-gathering%' OR
      "title" ILIKE E'%private\\_gathering%' OR
      "title" ILIKE E'%private.gathering%' OR
      "title" ILIKE E'%private|gathering%' OR
      "title" ILIKE E'%private/gathering%' OR
      "title" ILIKE E'%private\\\\gathering%' OR
      "title" ILIKE E'%private:gathering%' OR
      "title" ILIKE E'%private;gathering%' OR
      "title" ILIKE E'%private\u00A0gathering%' OR
      "title" ILIKE E'%private\u200Bgathering%' OR
      "title" ILIKE E'%invite only%' OR
      "title" ILIKE E'%invite\tonly%' OR
      "title" ILIKE E'%invite-only%' OR
      "title" ILIKE E'%invite\\_only%' OR
      "title" ILIKE E'%invite.only%' OR
      "title" ILIKE E'%invite|only%' OR
      "title" ILIKE E'%invite/only%' OR
      "title" ILIKE E'%invite\\\\only%' OR
      "title" ILIKE E'%invite:only%' OR
      "title" ILIKE E'%invite;only%' OR
      "title" ILIKE E'%invite\u00A0only%' OR
      "title" ILIKE E'%invite\u200Bonly%' OR
      "title" ILIKE E'%invites only%' OR
      "title" ILIKE E'%invites\tonly%' OR
      "title" ILIKE E'%invites-only%' OR
      "title" ILIKE E'%invites\\_only%' OR
      "title" ILIKE E'%invites.only%' OR
      "title" ILIKE E'%invites|only%' OR
      "title" ILIKE E'%invites/only%' OR
      "title" ILIKE E'%invites\\\\only%' OR
      "title" ILIKE E'%invites:only%' OR
      "title" ILIKE E'%invites;only%' OR
      "title" ILIKE E'%invites\u00A0only%' OR
      "title" ILIKE E'%invites\u200Bonly%' OR
      "title" ILIKE E'%invitation only%' OR
      "title" ILIKE E'%invitation\tonly%' OR
      "title" ILIKE E'%invitation-only%' OR
      "title" ILIKE E'%invitation\\_only%' OR
      "title" ILIKE E'%invitation.only%' OR
      "title" ILIKE E'%invitation|only%' OR
      "title" ILIKE E'%invitation/only%' OR
      "title" ILIKE E'%invitation\\\\only%' OR
      "title" ILIKE E'%invitation:only%' OR
      "title" ILIKE E'%invitation;only%' OR
      "title" ILIKE E'%invitation\u00A0only%' OR
      "title" ILIKE E'%invitation\u200Bonly%' OR
      "title" ILIKE E'%by invitation%' OR
      "title" ILIKE E'%by\tinvitation%' OR
      "title" ILIKE E'%by-invitation%' OR
      "title" ILIKE E'%by\\_invitation%' OR
      "title" ILIKE E'%by.invitation%' OR
      "title" ILIKE E'%by|invitation%' OR
      "title" ILIKE E'%by/invitation%' OR
      "title" ILIKE E'%by\\\\invitation%' OR
      "title" ILIKE E'%by:invitation%' OR
      "title" ILIKE E'%by;invitation%' OR
      "title" ILIKE E'%by\u00A0invitation%' OR
      "title" ILIKE E'%by\u200Binvitation%' OR
      "title" ILIKE E'%graduation dinner%' OR
      "title" ILIKE E'%graduation\tdinner%' OR
      "title" ILIKE E'%graduation-dinner%' OR
      "title" ILIKE E'%graduation\\_dinner%' OR
      "title" ILIKE E'%graduation.dinner%' OR
      "title" ILIKE E'%graduation|dinner%' OR
      "title" ILIKE E'%graduation/dinner%' OR
      "title" ILIKE E'%graduation\\\\dinner%' OR
      "title" ILIKE E'%graduation:dinner%' OR
      "title" ILIKE E'%graduation;dinner%' OR
      "title" ILIKE E'%graduation\u00A0dinner%' OR
      "title" ILIKE E'%graduation\u200Bdinner%' OR
      "title" ILIKE E'%graduation ball%' OR
      "title" ILIKE E'%graduation\tball%' OR
      "title" ILIKE E'%graduation-ball%' OR
      "title" ILIKE E'%graduation\\_ball%' OR
      "title" ILIKE E'%graduation.ball%' OR
      "title" ILIKE E'%graduation|ball%' OR
      "title" ILIKE E'%graduation/ball%' OR
      "title" ILIKE E'%graduation\\\\ball%' OR
      "title" ILIKE E'%graduation:ball%' OR
      "title" ILIKE E'%graduation;ball%' OR
      "title" ILIKE E'%graduation\u00A0ball%' OR
      "title" ILIKE E'%graduation\u200Bball%' OR
      "title" ILIKE E'%school formal%' OR
      "title" ILIKE E'%school\tformal%' OR
      "title" ILIKE E'%school-formal%' OR
      "title" ILIKE E'%school\\_formal%' OR
      "title" ILIKE E'%school.formal%' OR
      "title" ILIKE E'%school|formal%' OR
      "title" ILIKE E'%school/formal%' OR
      "title" ILIKE E'%school\\\\formal%' OR
      "title" ILIKE E'%school:formal%' OR
      "title" ILIKE E'%school;formal%' OR
      "title" ILIKE E'%school\u00A0formal%' OR
      "title" ILIKE E'%school\u200Bformal%' OR
      "title" ILIKE E'%\uFF54\uFF45\uFF53\uFF54\u3000\uFF54\uFF45\uFF53\uFF54%' OR
      "title" ILIKE E'%\uFF50\uFF52\uFF49\uFF56\uFF41\uFF54\uFF45\u3000\uFF45\uFF56\uFF45\uFF4E\uFF54%' OR
      "title" ILIKE E'%\uFF50\uFF52\uFF49\uFF56\uFF41\uFF54\uFF45\u3000\uFF50\uFF41\uFF52\uFF54\uFF59%' OR
      "title" ILIKE E'%\uFF49\uFF4E\uFF56\uFF49\uFF54\uFF45\u3000\uFF4F\uFF4E\uFF4C\uFF59%' OR
      "title" ILIKE E'%\uFF49\uFF4E\uFF56\uFF49\uFF54\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF4F\uFF4E\uFF4C\uFF59%' OR
      "title" ILIKE E'%\uFF53\uFF43\uFF48\uFF4F\uFF4F\uFF4C\u3000\uFF46\uFF4F\uFF52\uFF4D\uFF41\uFF4C%' OR
      "title" ILIKE E'%\uFF47\uFF52\uFF41\uFF44\uFF55\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF44\uFF49\uFF4E\uFF4E\uFF45\uFF52%' OR
      "title" ILIKE E'%\uFF47\uFF52\uFF41\uFF44\uFF55\uFF41\uFF54\uFF49\uFF4F\uFF4E\u3000\uFF42\uFF41\uFF4C\uFF4C%' OR
      "title" ILIKE E'\uFF54\uFF45\uFF53\uFF54\u3000%' OR
      "title" ILIKE E'\uFF51\uFF41\u3000\uFF54\uFF45\uFF53\uFF54%'
 );
SELECT count(*) AS event_status_mismatches FROM "Event"
 WHERE "statusSqlHidden" <> (
      ("status" ILIKE E'%n%' OR
        "status" ILIKE E'%N%' OR
        "status" ILIKE E'%\uFF4E%' OR
        "status" ILIKE E'%\uFF2E%' OR
        "status" ILIKE E'%\u00D1%' OR
        "status" ILIKE E'%\u00F1%' OR
        "status" ILIKE E'%\u0143%' OR
        "status" ILIKE E'%\u0144%' OR
        "status" ILIKE E'%\u0145%' OR
        "status" ILIKE E'%\u0146%' OR
        "status" ILIKE E'%\u0147%' OR
        "status" ILIKE E'%\u0148%' OR
        "status" ILIKE E'%\u01F8%' OR
        "status" ILIKE E'%\u01F9%' OR
        "status" ILIKE E'%\u1E44%' OR
        "status" ILIKE E'%\u1E45%' OR
        "status" ILIKE E'%\u1E46%' OR
        "status" ILIKE E'%\u1E47%' OR
        "status" ILIKE E'%\u1E48%' OR
        "status" ILIKE E'%\u1E49%' OR
        "status" ILIKE E'%\u1E4A%' OR
        "status" ILIKE E'%\u1E4B%' OR
        "status" ILIKE E'%\u2099%' OR
        "status" ILIKE E'%\u24C3%' OR
        "status" ILIKE E'%\u24DD%') AND
      ("status" ILIKE E'%l%' OR
        "status" ILIKE E'%L%' OR
        "status" ILIKE E'%\uFF4C%' OR
        "status" ILIKE E'%\uFF2C%' OR
        "status" ILIKE E'%\u0139%' OR
        "status" ILIKE E'%\u013A%' OR
        "status" ILIKE E'%\u013B%' OR
        "status" ILIKE E'%\u013C%' OR
        "status" ILIKE E'%\u013D%' OR
        "status" ILIKE E'%\u013E%' OR
        "status" ILIKE E'%\u1E36%' OR
        "status" ILIKE E'%\u1E37%' OR
        "status" ILIKE E'%\u1E38%' OR
        "status" ILIKE E'%\u1E39%' OR
        "status" ILIKE E'%\u1E3A%' OR
        "status" ILIKE E'%\u1E3B%' OR
        "status" ILIKE E'%\u1E3C%' OR
        "status" ILIKE E'%\u1E3D%' OR
        "status" ILIKE E'%\u2097%' OR
        "status" ILIKE E'%\u2113%' OR
        "status" ILIKE E'%\u24C1%' OR
        "status" ILIKE E'%\u24DB%') AND
      ("status" ILIKE E'%c%' OR
        "status" ILIKE E'%C%' OR
        "status" ILIKE E'%\uFF43%' OR
        "status" ILIKE E'%\uFF23%' OR
        "status" ILIKE E'%\u00C7%' OR
        "status" ILIKE E'%\u00E7%' OR
        "status" ILIKE E'%\u0106%' OR
        "status" ILIKE E'%\u0107%' OR
        "status" ILIKE E'%\u0108%' OR
        "status" ILIKE E'%\u0109%' OR
        "status" ILIKE E'%\u010A%' OR
        "status" ILIKE E'%\u010B%' OR
        "status" ILIKE E'%\u010C%' OR
        "status" ILIKE E'%\u010D%' OR
        "status" ILIKE E'%\u1E08%' OR
        "status" ILIKE E'%\u1E09%' OR
        "status" ILIKE E'%\u24B8%' OR
        "status" ILIKE E'%\u24D2%') AND
      ("status" ILIKE E'%a%' OR
        "status" ILIKE E'%A%' OR
        "status" ILIKE E'%\uFF41%' OR
        "status" ILIKE E'%\uFF21%' OR
        "status" ILIKE E'%\u00AA%' OR
        "status" ILIKE E'%\u00C0%' OR
        "status" ILIKE E'%\u00C1%' OR
        "status" ILIKE E'%\u00C2%' OR
        "status" ILIKE E'%\u00C3%' OR
        "status" ILIKE E'%\u00C4%' OR
        "status" ILIKE E'%\u00C5%' OR
        "status" ILIKE E'%\u00E0%' OR
        "status" ILIKE E'%\u00E1%' OR
        "status" ILIKE E'%\u00E2%' OR
        "status" ILIKE E'%\u00E3%' OR
        "status" ILIKE E'%\u00E4%' OR
        "status" ILIKE E'%\u00E5%' OR
        "status" ILIKE E'%\u0100%' OR
        "status" ILIKE E'%\u0101%' OR
        "status" ILIKE E'%\u0102%' OR
        "status" ILIKE E'%\u0103%' OR
        "status" ILIKE E'%\u0104%' OR
        "status" ILIKE E'%\u0105%' OR
        "status" ILIKE E'%\u01CD%' OR
        "status" ILIKE E'%\u01CE%' OR
        "status" ILIKE E'%\u01DE%' OR
        "status" ILIKE E'%\u01DF%' OR
        "status" ILIKE E'%\u01E0%' OR
        "status" ILIKE E'%\u01E1%' OR
        "status" ILIKE E'%\u01FA%' OR
        "status" ILIKE E'%\u01FB%' OR
        "status" ILIKE E'%\u0200%' OR
        "status" ILIKE E'%\u0201%' OR
        "status" ILIKE E'%\u0202%' OR
        "status" ILIKE E'%\u0203%' OR
        "status" ILIKE E'%\u0226%' OR
        "status" ILIKE E'%\u0227%' OR
        "status" ILIKE E'%\u1E00%' OR
        "status" ILIKE E'%\u1E01%' OR
        "status" ILIKE E'%\u1EA0%' OR
        "status" ILIKE E'%\u1EA1%' OR
        "status" ILIKE E'%\u1EA2%' OR
        "status" ILIKE E'%\u1EA3%' OR
        "status" ILIKE E'%\u1EA4%' OR
        "status" ILIKE E'%\u1EA5%' OR
        "status" ILIKE E'%\u1EA6%' OR
        "status" ILIKE E'%\u1EA7%' OR
        "status" ILIKE E'%\u1EA8%' OR
        "status" ILIKE E'%\u1EA9%' OR
        "status" ILIKE E'%\u1EAA%' OR
        "status" ILIKE E'%\u1EAB%' OR
        "status" ILIKE E'%\u1EAC%' OR
        "status" ILIKE E'%\u1EAD%' OR
        "status" ILIKE E'%\u1EAE%' OR
        "status" ILIKE E'%\u1EAF%' OR
        "status" ILIKE E'%\u1EB0%' OR
        "status" ILIKE E'%\u1EB1%' OR
        "status" ILIKE E'%\u1EB2%' OR
        "status" ILIKE E'%\u1EB3%' OR
        "status" ILIKE E'%\u1EB4%' OR
        "status" ILIKE E'%\u1EB5%' OR
        "status" ILIKE E'%\u1EB6%' OR
        "status" ILIKE E'%\u1EB7%' OR
        "status" ILIKE E'%\u2090%' OR
        "status" ILIKE E'%\u24B6%' OR
        "status" ILIKE E'%\u24D0%')
    ) AND lower("status") NOT IN (
        lower(E'not cancelled'),
        lower(E'not  cancelled'),
        lower(E'not\tcancelled'),
        lower(E'not\t\tcancelled'),
        lower(E'not-cancelled'),
        lower(E'not--cancelled'),
        lower(E'not_cancelled'),
        lower(E'not__cancelled'),
        lower(E'not - cancelled'),
        lower(E'not -cancelled'),
        lower(E'not- cancelled'),
        lower(E'not.cancelled'),
        lower(E'not..cancelled'),
        lower(E'not/cancelled'),
        lower(E'not//cancelled'),
        lower(E'not|cancelled'),
        lower(E'not||cancelled'),
        lower(E'not:cancelled'),
        lower(E'not::cancelled'),
        lower(E'not;cancelled'),
        lower(E'not;;cancelled'),
        lower(E'not\\cancelled'),
        lower(E'not\u000Bcancelled'),
        lower(E'not\fcancelled'),
        lower(E'not\rcancelled'),
        lower(E'notcancelled'),
        lower(E'not\u00A0cancelled'),
        lower(E'\uFF4E\uFF4F\uFF54\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E' not cancelled'),
        lower(E'not cancelled '),
        lower(E' not cancelled '),
        lower(E'\tnot cancelled'),
        lower(E'not cancelled\t'),
        lower(E'\tnot cancelled\t'),
        lower(E'\nnot cancelled'),
        lower(E'not cancelled\n'),
        lower(E'\nnot cancelled\n'),
        lower(E'\rnot cancelled'),
        lower(E'not cancelled\r'),
        lower(E'\rnot cancelled\r'),
        lower(E'\u000Bnot cancelled'),
        lower(E'not cancelled\u000B'),
        lower(E'\u000Bnot cancelled\u000B'),
        lower(E'\fnot cancelled'),
        lower(E'not cancelled\f'),
        lower(E'\fnot cancelled\f'),
        lower(E'\u00A0not cancelled'),
        lower(E'not cancelled\u00A0'),
        lower(E'\u00A0not cancelled\u00A0'),
        lower(E'\tnot cancelled\n'),
        lower(E'\nnot cancelled\t'),
        lower(E'  not cancelled'),
        lower(E'not cancelled  '),
        lower(E'\t\tnot cancelled'),
        lower(E'not cancelled\t\t'),
        lower(E'not cancelled.'),
        lower(E'not cancelled!'),
        lower(E'not cancelled,'),
        lower(E'not cancelled:'),
        lower(E'not cancelled;'),
        lower(E'not cancelled!!'),
        lower(E' not cancelled.'),
        lower(E'(not cancelled)'),
        lower(E'[not cancelled]'),
        lower(E' not-cancelled'),
        lower(E'not-cancelled '),
        lower(E' not-cancelled '),
        lower(E'\tnot-cancelled'),
        lower(E'not-cancelled\t'),
        lower(E'\tnot-cancelled\t'),
        lower(E'\nnot-cancelled'),
        lower(E'not-cancelled\n'),
        lower(E'\nnot-cancelled\n'),
        lower(E'\rnot-cancelled'),
        lower(E'not-cancelled\r'),
        lower(E'\rnot-cancelled\r'),
        lower(E'\u000Bnot-cancelled'),
        lower(E'not-cancelled\u000B'),
        lower(E'\u000Bnot-cancelled\u000B'),
        lower(E'\fnot-cancelled'),
        lower(E'not-cancelled\f'),
        lower(E'\fnot-cancelled\f'),
        lower(E'\u00A0not-cancelled'),
        lower(E'not-cancelled\u00A0'),
        lower(E'\u00A0not-cancelled\u00A0'),
        lower(E'\tnot-cancelled\n'),
        lower(E'\nnot-cancelled\t'),
        lower(E'  not-cancelled'),
        lower(E'not-cancelled  '),
        lower(E'\t\tnot-cancelled'),
        lower(E'not-cancelled\t\t'),
        lower(E'not-cancelled.'),
        lower(E'not-cancelled!'),
        lower(E'not-cancelled,'),
        lower(E'not-cancelled:'),
        lower(E'not-cancelled;'),
        lower(E'not-cancelled!!'),
        lower(E' not-cancelled.'),
        lower(E'(not-cancelled)'),
        lower(E'[not-cancelled]'),
        lower(E' not_cancelled'),
        lower(E'not_cancelled '),
        lower(E' not_cancelled '),
        lower(E'\tnot_cancelled'),
        lower(E'not_cancelled\t'),
        lower(E'\tnot_cancelled\t'),
        lower(E'\nnot_cancelled'),
        lower(E'not_cancelled\n'),
        lower(E'\nnot_cancelled\n'),
        lower(E'\rnot_cancelled'),
        lower(E'not_cancelled\r'),
        lower(E'\rnot_cancelled\r'),
        lower(E'\u000Bnot_cancelled'),
        lower(E'not_cancelled\u000B'),
        lower(E'\u000Bnot_cancelled\u000B'),
        lower(E'\fnot_cancelled'),
        lower(E'not_cancelled\f'),
        lower(E'\fnot_cancelled\f'),
        lower(E'\u00A0not_cancelled'),
        lower(E'not_cancelled\u00A0'),
        lower(E'\u00A0not_cancelled\u00A0'),
        lower(E'\tnot_cancelled\n'),
        lower(E'\nnot_cancelled\t'),
        lower(E'  not_cancelled'),
        lower(E'not_cancelled  '),
        lower(E'\t\tnot_cancelled'),
        lower(E'not_cancelled\t\t'),
        lower(E'not_cancelled.'),
        lower(E'not_cancelled!'),
        lower(E'not_cancelled,'),
        lower(E'not_cancelled:'),
        lower(E'not_cancelled;'),
        lower(E'not_cancelled!!'),
        lower(E' not_cancelled.'),
        lower(E'(not_cancelled)'),
        lower(E'[not_cancelled]'),
        lower(E' notcancelled'),
        lower(E'notcancelled '),
        lower(E' notcancelled '),
        lower(E'\tnotcancelled'),
        lower(E'notcancelled\t'),
        lower(E'\tnotcancelled\t'),
        lower(E'\nnotcancelled'),
        lower(E'notcancelled\n'),
        lower(E'\nnotcancelled\n'),
        lower(E'\rnotcancelled'),
        lower(E'notcancelled\r'),
        lower(E'\rnotcancelled\r'),
        lower(E'\u000Bnotcancelled'),
        lower(E'notcancelled\u000B'),
        lower(E'\u000Bnotcancelled\u000B'),
        lower(E'\fnotcancelled'),
        lower(E'notcancelled\f'),
        lower(E'\fnotcancelled\f'),
        lower(E'\u00A0notcancelled'),
        lower(E'notcancelled\u00A0'),
        lower(E'\u00A0notcancelled\u00A0'),
        lower(E'\tnotcancelled\n'),
        lower(E'\nnotcancelled\t'),
        lower(E'  notcancelled'),
        lower(E'notcancelled  '),
        lower(E'\t\tnotcancelled'),
        lower(E'notcancelled\t\t'),
        lower(E'notcancelled.'),
        lower(E'notcancelled!'),
        lower(E'notcancelled,'),
        lower(E'notcancelled:'),
        lower(E'notcancelled;'),
        lower(E'notcancelled!!'),
        lower(E' notcancelled.'),
        lower(E'(notcancelled)'),
        lower(E'[notcancelled]'),
        lower(E'not canceled'),
        lower(E'not  canceled'),
        lower(E'not\tcanceled'),
        lower(E'not\t\tcanceled'),
        lower(E'not-canceled'),
        lower(E'not--canceled'),
        lower(E'not_canceled'),
        lower(E'not__canceled'),
        lower(E'not - canceled'),
        lower(E'not -canceled'),
        lower(E'not- canceled'),
        lower(E'not.canceled'),
        lower(E'not..canceled'),
        lower(E'not/canceled'),
        lower(E'not//canceled'),
        lower(E'not|canceled'),
        lower(E'not||canceled'),
        lower(E'not:canceled'),
        lower(E'not::canceled'),
        lower(E'not;canceled'),
        lower(E'not;;canceled'),
        lower(E'not\\canceled'),
        lower(E'not\u000Bcanceled'),
        lower(E'not\fcanceled'),
        lower(E'not\rcanceled'),
        lower(E'notcanceled'),
        lower(E'not\u00A0canceled'),
        lower(E'\uFF4E\uFF4F\uFF54\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E' not canceled'),
        lower(E'not canceled '),
        lower(E' not canceled '),
        lower(E'\tnot canceled'),
        lower(E'not canceled\t'),
        lower(E'\tnot canceled\t'),
        lower(E'\nnot canceled'),
        lower(E'not canceled\n'),
        lower(E'\nnot canceled\n'),
        lower(E'\rnot canceled'),
        lower(E'not canceled\r'),
        lower(E'\rnot canceled\r'),
        lower(E'\u000Bnot canceled'),
        lower(E'not canceled\u000B'),
        lower(E'\u000Bnot canceled\u000B'),
        lower(E'\fnot canceled'),
        lower(E'not canceled\f'),
        lower(E'\fnot canceled\f'),
        lower(E'\u00A0not canceled'),
        lower(E'not canceled\u00A0'),
        lower(E'\u00A0not canceled\u00A0'),
        lower(E'\tnot canceled\n'),
        lower(E'\nnot canceled\t'),
        lower(E'  not canceled'),
        lower(E'not canceled  '),
        lower(E'\t\tnot canceled'),
        lower(E'not canceled\t\t'),
        lower(E'not canceled.'),
        lower(E'not canceled!'),
        lower(E'not canceled,'),
        lower(E'not canceled:'),
        lower(E'not canceled;'),
        lower(E'not canceled!!'),
        lower(E' not canceled.'),
        lower(E'(not canceled)'),
        lower(E'[not canceled]'),
        lower(E' not-canceled'),
        lower(E'not-canceled '),
        lower(E' not-canceled '),
        lower(E'\tnot-canceled'),
        lower(E'not-canceled\t'),
        lower(E'\tnot-canceled\t'),
        lower(E'\nnot-canceled'),
        lower(E'not-canceled\n'),
        lower(E'\nnot-canceled\n'),
        lower(E'\rnot-canceled'),
        lower(E'not-canceled\r'),
        lower(E'\rnot-canceled\r'),
        lower(E'\u000Bnot-canceled'),
        lower(E'not-canceled\u000B'),
        lower(E'\u000Bnot-canceled\u000B'),
        lower(E'\fnot-canceled'),
        lower(E'not-canceled\f'),
        lower(E'\fnot-canceled\f'),
        lower(E'\u00A0not-canceled'),
        lower(E'not-canceled\u00A0'),
        lower(E'\u00A0not-canceled\u00A0'),
        lower(E'\tnot-canceled\n'),
        lower(E'\nnot-canceled\t'),
        lower(E'  not-canceled'),
        lower(E'not-canceled  '),
        lower(E'\t\tnot-canceled'),
        lower(E'not-canceled\t\t'),
        lower(E'not-canceled.'),
        lower(E'not-canceled!'),
        lower(E'not-canceled,'),
        lower(E'not-canceled:'),
        lower(E'not-canceled;'),
        lower(E'not-canceled!!'),
        lower(E' not-canceled.'),
        lower(E'(not-canceled)'),
        lower(E'[not-canceled]'),
        lower(E' not_canceled'),
        lower(E'not_canceled '),
        lower(E' not_canceled '),
        lower(E'\tnot_canceled'),
        lower(E'not_canceled\t'),
        lower(E'\tnot_canceled\t'),
        lower(E'\nnot_canceled'),
        lower(E'not_canceled\n'),
        lower(E'\nnot_canceled\n'),
        lower(E'\rnot_canceled'),
        lower(E'not_canceled\r'),
        lower(E'\rnot_canceled\r'),
        lower(E'\u000Bnot_canceled'),
        lower(E'not_canceled\u000B'),
        lower(E'\u000Bnot_canceled\u000B'),
        lower(E'\fnot_canceled'),
        lower(E'not_canceled\f'),
        lower(E'\fnot_canceled\f'),
        lower(E'\u00A0not_canceled'),
        lower(E'not_canceled\u00A0'),
        lower(E'\u00A0not_canceled\u00A0'),
        lower(E'\tnot_canceled\n'),
        lower(E'\nnot_canceled\t'),
        lower(E'  not_canceled'),
        lower(E'not_canceled  '),
        lower(E'\t\tnot_canceled'),
        lower(E'not_canceled\t\t'),
        lower(E'not_canceled.'),
        lower(E'not_canceled!'),
        lower(E'not_canceled,'),
        lower(E'not_canceled:'),
        lower(E'not_canceled;'),
        lower(E'not_canceled!!'),
        lower(E' not_canceled.'),
        lower(E'(not_canceled)'),
        lower(E'[not_canceled]'),
        lower(E' notcanceled'),
        lower(E'notcanceled '),
        lower(E' notcanceled '),
        lower(E'\tnotcanceled'),
        lower(E'notcanceled\t'),
        lower(E'\tnotcanceled\t'),
        lower(E'\nnotcanceled'),
        lower(E'notcanceled\n'),
        lower(E'\nnotcanceled\n'),
        lower(E'\rnotcanceled'),
        lower(E'notcanceled\r'),
        lower(E'\rnotcanceled\r'),
        lower(E'\u000Bnotcanceled'),
        lower(E'notcanceled\u000B'),
        lower(E'\u000Bnotcanceled\u000B'),
        lower(E'\fnotcanceled'),
        lower(E'notcanceled\f'),
        lower(E'\fnotcanceled\f'),
        lower(E'\u00A0notcanceled'),
        lower(E'notcanceled\u00A0'),
        lower(E'\u00A0notcanceled\u00A0'),
        lower(E'\tnotcanceled\n'),
        lower(E'\nnotcanceled\t'),
        lower(E'  notcanceled'),
        lower(E'notcanceled  '),
        lower(E'\t\tnotcanceled'),
        lower(E'notcanceled\t\t'),
        lower(E'notcanceled.'),
        lower(E'notcanceled!'),
        lower(E'notcanceled,'),
        lower(E'notcanceled:'),
        lower(E'notcanceled;'),
        lower(E'notcanceled!!'),
        lower(E' notcanceled.'),
        lower(E'(notcanceled)'),
        lower(E'[notcanceled]'),
        lower(E'not cancellation'),
        lower(E'not  cancellation'),
        lower(E'not\tcancellation'),
        lower(E'not\t\tcancellation'),
        lower(E'not-cancellation'),
        lower(E'not--cancellation'),
        lower(E'not_cancellation'),
        lower(E'not__cancellation'),
        lower(E'not - cancellation'),
        lower(E'not -cancellation'),
        lower(E'not- cancellation'),
        lower(E'not.cancellation'),
        lower(E'not..cancellation'),
        lower(E'not/cancellation'),
        lower(E'not//cancellation'),
        lower(E'not|cancellation'),
        lower(E'not||cancellation'),
        lower(E'not:cancellation'),
        lower(E'not::cancellation'),
        lower(E'not;cancellation'),
        lower(E'not;;cancellation'),
        lower(E'not\\cancellation'),
        lower(E'not\u000Bcancellation'),
        lower(E'not\fcancellation'),
        lower(E'not\rcancellation'),
        lower(E'notcancellation'),
        lower(E'not\u00A0cancellation'),
        lower(E'\uFF4E\uFF4F\uFF54\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF4F\uFF54\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF2F\uFF34\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E' not cancellation'),
        lower(E'not cancellation '),
        lower(E' not cancellation '),
        lower(E'\tnot cancellation'),
        lower(E'not cancellation\t'),
        lower(E'\tnot cancellation\t'),
        lower(E'\nnot cancellation'),
        lower(E'not cancellation\n'),
        lower(E'\nnot cancellation\n'),
        lower(E'\rnot cancellation'),
        lower(E'not cancellation\r'),
        lower(E'\rnot cancellation\r'),
        lower(E'\u000Bnot cancellation'),
        lower(E'not cancellation\u000B'),
        lower(E'\u000Bnot cancellation\u000B'),
        lower(E'\fnot cancellation'),
        lower(E'not cancellation\f'),
        lower(E'\fnot cancellation\f'),
        lower(E'\u00A0not cancellation'),
        lower(E'not cancellation\u00A0'),
        lower(E'\u00A0not cancellation\u00A0'),
        lower(E'\tnot cancellation\n'),
        lower(E'\nnot cancellation\t'),
        lower(E'  not cancellation'),
        lower(E'not cancellation  '),
        lower(E'\t\tnot cancellation'),
        lower(E'not cancellation\t\t'),
        lower(E'not cancellation.'),
        lower(E'not cancellation!'),
        lower(E'not cancellation,'),
        lower(E'not cancellation:'),
        lower(E'not cancellation;'),
        lower(E'not cancellation!!'),
        lower(E' not cancellation.'),
        lower(E'(not cancellation)'),
        lower(E'[not cancellation]'),
        lower(E' not-cancellation'),
        lower(E'not-cancellation '),
        lower(E' not-cancellation '),
        lower(E'\tnot-cancellation'),
        lower(E'not-cancellation\t'),
        lower(E'\tnot-cancellation\t'),
        lower(E'\nnot-cancellation'),
        lower(E'not-cancellation\n'),
        lower(E'\nnot-cancellation\n'),
        lower(E'\rnot-cancellation'),
        lower(E'not-cancellation\r'),
        lower(E'\rnot-cancellation\r'),
        lower(E'\u000Bnot-cancellation'),
        lower(E'not-cancellation\u000B'),
        lower(E'\u000Bnot-cancellation\u000B'),
        lower(E'\fnot-cancellation'),
        lower(E'not-cancellation\f'),
        lower(E'\fnot-cancellation\f'),
        lower(E'\u00A0not-cancellation'),
        lower(E'not-cancellation\u00A0'),
        lower(E'\u00A0not-cancellation\u00A0'),
        lower(E'\tnot-cancellation\n'),
        lower(E'\nnot-cancellation\t'),
        lower(E'  not-cancellation'),
        lower(E'not-cancellation  '),
        lower(E'\t\tnot-cancellation'),
        lower(E'not-cancellation\t\t'),
        lower(E'not-cancellation.'),
        lower(E'not-cancellation!'),
        lower(E'not-cancellation,'),
        lower(E'not-cancellation:'),
        lower(E'not-cancellation;'),
        lower(E'not-cancellation!!'),
        lower(E' not-cancellation.'),
        lower(E'(not-cancellation)'),
        lower(E'[not-cancellation]'),
        lower(E' not_cancellation'),
        lower(E'not_cancellation '),
        lower(E' not_cancellation '),
        lower(E'\tnot_cancellation'),
        lower(E'not_cancellation\t'),
        lower(E'\tnot_cancellation\t'),
        lower(E'\nnot_cancellation'),
        lower(E'not_cancellation\n'),
        lower(E'\nnot_cancellation\n'),
        lower(E'\rnot_cancellation'),
        lower(E'not_cancellation\r'),
        lower(E'\rnot_cancellation\r'),
        lower(E'\u000Bnot_cancellation'),
        lower(E'not_cancellation\u000B'),
        lower(E'\u000Bnot_cancellation\u000B'),
        lower(E'\fnot_cancellation'),
        lower(E'not_cancellation\f'),
        lower(E'\fnot_cancellation\f'),
        lower(E'\u00A0not_cancellation'),
        lower(E'not_cancellation\u00A0'),
        lower(E'\u00A0not_cancellation\u00A0'),
        lower(E'\tnot_cancellation\n'),
        lower(E'\nnot_cancellation\t'),
        lower(E'  not_cancellation'),
        lower(E'not_cancellation  '),
        lower(E'\t\tnot_cancellation'),
        lower(E'not_cancellation\t\t'),
        lower(E'not_cancellation.'),
        lower(E'not_cancellation!'),
        lower(E'not_cancellation,'),
        lower(E'not_cancellation:'),
        lower(E'not_cancellation;'),
        lower(E'not_cancellation!!'),
        lower(E' not_cancellation.'),
        lower(E'(not_cancellation)'),
        lower(E'[not_cancellation]'),
        lower(E' notcancellation'),
        lower(E'notcancellation '),
        lower(E' notcancellation '),
        lower(E'\tnotcancellation'),
        lower(E'notcancellation\t'),
        lower(E'\tnotcancellation\t'),
        lower(E'\nnotcancellation'),
        lower(E'notcancellation\n'),
        lower(E'\nnotcancellation\n'),
        lower(E'\rnotcancellation'),
        lower(E'notcancellation\r'),
        lower(E'\rnotcancellation\r'),
        lower(E'\u000Bnotcancellation'),
        lower(E'notcancellation\u000B'),
        lower(E'\u000Bnotcancellation\u000B'),
        lower(E'\fnotcancellation'),
        lower(E'notcancellation\f'),
        lower(E'\fnotcancellation\f'),
        lower(E'\u00A0notcancellation'),
        lower(E'notcancellation\u00A0'),
        lower(E'\u00A0notcancellation\u00A0'),
        lower(E'\tnotcancellation\n'),
        lower(E'\nnotcancellation\t'),
        lower(E'  notcancellation'),
        lower(E'notcancellation  '),
        lower(E'\t\tnotcancellation'),
        lower(E'notcancellation\t\t'),
        lower(E'notcancellation.'),
        lower(E'notcancellation!'),
        lower(E'notcancellation,'),
        lower(E'notcancellation:'),
        lower(E'notcancellation;'),
        lower(E'notcancellation!!'),
        lower(E' notcancellation.'),
        lower(E'(notcancellation)'),
        lower(E'[notcancellation]'),
        lower(E'never cancelled'),
        lower(E'never  cancelled'),
        lower(E'never\tcancelled'),
        lower(E'never\t\tcancelled'),
        lower(E'never-cancelled'),
        lower(E'never--cancelled'),
        lower(E'never_cancelled'),
        lower(E'never__cancelled'),
        lower(E'never - cancelled'),
        lower(E'never -cancelled'),
        lower(E'never- cancelled'),
        lower(E'never.cancelled'),
        lower(E'never..cancelled'),
        lower(E'never/cancelled'),
        lower(E'never//cancelled'),
        lower(E'never|cancelled'),
        lower(E'never||cancelled'),
        lower(E'never:cancelled'),
        lower(E'never::cancelled'),
        lower(E'never;cancelled'),
        lower(E'never;;cancelled'),
        lower(E'never\\cancelled'),
        lower(E'never\u000Bcancelled'),
        lower(E'never\fcancelled'),
        lower(E'never\rcancelled'),
        lower(E'nevercancelled'),
        lower(E'never\u00A0cancelled'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E' never cancelled'),
        lower(E'never cancelled '),
        lower(E' never cancelled '),
        lower(E'\tnever cancelled'),
        lower(E'never cancelled\t'),
        lower(E'\tnever cancelled\t'),
        lower(E'\nnever cancelled'),
        lower(E'never cancelled\n'),
        lower(E'\nnever cancelled\n'),
        lower(E'\rnever cancelled'),
        lower(E'never cancelled\r'),
        lower(E'\rnever cancelled\r'),
        lower(E'\u000Bnever cancelled'),
        lower(E'never cancelled\u000B'),
        lower(E'\u000Bnever cancelled\u000B'),
        lower(E'\fnever cancelled'),
        lower(E'never cancelled\f'),
        lower(E'\fnever cancelled\f'),
        lower(E'\u00A0never cancelled'),
        lower(E'never cancelled\u00A0'),
        lower(E'\u00A0never cancelled\u00A0'),
        lower(E'\tnever cancelled\n'),
        lower(E'\nnever cancelled\t'),
        lower(E'  never cancelled'),
        lower(E'never cancelled  '),
        lower(E'\t\tnever cancelled'),
        lower(E'never cancelled\t\t'),
        lower(E'never cancelled.'),
        lower(E'never cancelled!'),
        lower(E'never cancelled,'),
        lower(E'never cancelled:'),
        lower(E'never cancelled;'),
        lower(E'never cancelled!!'),
        lower(E' never cancelled.'),
        lower(E'(never cancelled)'),
        lower(E'[never cancelled]'),
        lower(E' never-cancelled'),
        lower(E'never-cancelled '),
        lower(E' never-cancelled '),
        lower(E'\tnever-cancelled'),
        lower(E'never-cancelled\t'),
        lower(E'\tnever-cancelled\t'),
        lower(E'\nnever-cancelled'),
        lower(E'never-cancelled\n'),
        lower(E'\nnever-cancelled\n'),
        lower(E'\rnever-cancelled'),
        lower(E'never-cancelled\r'),
        lower(E'\rnever-cancelled\r'),
        lower(E'\u000Bnever-cancelled'),
        lower(E'never-cancelled\u000B'),
        lower(E'\u000Bnever-cancelled\u000B'),
        lower(E'\fnever-cancelled'),
        lower(E'never-cancelled\f'),
        lower(E'\fnever-cancelled\f'),
        lower(E'\u00A0never-cancelled'),
        lower(E'never-cancelled\u00A0'),
        lower(E'\u00A0never-cancelled\u00A0'),
        lower(E'\tnever-cancelled\n'),
        lower(E'\nnever-cancelled\t'),
        lower(E'  never-cancelled'),
        lower(E'never-cancelled  '),
        lower(E'\t\tnever-cancelled'),
        lower(E'never-cancelled\t\t'),
        lower(E'never-cancelled.'),
        lower(E'never-cancelled!'),
        lower(E'never-cancelled,'),
        lower(E'never-cancelled:'),
        lower(E'never-cancelled;'),
        lower(E'never-cancelled!!'),
        lower(E' never-cancelled.'),
        lower(E'(never-cancelled)'),
        lower(E'[never-cancelled]'),
        lower(E' never_cancelled'),
        lower(E'never_cancelled '),
        lower(E' never_cancelled '),
        lower(E'\tnever_cancelled'),
        lower(E'never_cancelled\t'),
        lower(E'\tnever_cancelled\t'),
        lower(E'\nnever_cancelled'),
        lower(E'never_cancelled\n'),
        lower(E'\nnever_cancelled\n'),
        lower(E'\rnever_cancelled'),
        lower(E'never_cancelled\r'),
        lower(E'\rnever_cancelled\r'),
        lower(E'\u000Bnever_cancelled'),
        lower(E'never_cancelled\u000B'),
        lower(E'\u000Bnever_cancelled\u000B'),
        lower(E'\fnever_cancelled'),
        lower(E'never_cancelled\f'),
        lower(E'\fnever_cancelled\f'),
        lower(E'\u00A0never_cancelled'),
        lower(E'never_cancelled\u00A0'),
        lower(E'\u00A0never_cancelled\u00A0'),
        lower(E'\tnever_cancelled\n'),
        lower(E'\nnever_cancelled\t'),
        lower(E'  never_cancelled'),
        lower(E'never_cancelled  '),
        lower(E'\t\tnever_cancelled'),
        lower(E'never_cancelled\t\t'),
        lower(E'never_cancelled.'),
        lower(E'never_cancelled!'),
        lower(E'never_cancelled,'),
        lower(E'never_cancelled:'),
        lower(E'never_cancelled;'),
        lower(E'never_cancelled!!'),
        lower(E' never_cancelled.'),
        lower(E'(never_cancelled)'),
        lower(E'[never_cancelled]'),
        lower(E' nevercancelled'),
        lower(E'nevercancelled '),
        lower(E' nevercancelled '),
        lower(E'\tnevercancelled'),
        lower(E'nevercancelled\t'),
        lower(E'\tnevercancelled\t'),
        lower(E'\nnevercancelled'),
        lower(E'nevercancelled\n'),
        lower(E'\nnevercancelled\n'),
        lower(E'\rnevercancelled'),
        lower(E'nevercancelled\r'),
        lower(E'\rnevercancelled\r'),
        lower(E'\u000Bnevercancelled'),
        lower(E'nevercancelled\u000B'),
        lower(E'\u000Bnevercancelled\u000B'),
        lower(E'\fnevercancelled'),
        lower(E'nevercancelled\f'),
        lower(E'\fnevercancelled\f'),
        lower(E'\u00A0nevercancelled'),
        lower(E'nevercancelled\u00A0'),
        lower(E'\u00A0nevercancelled\u00A0'),
        lower(E'\tnevercancelled\n'),
        lower(E'\nnevercancelled\t'),
        lower(E'  nevercancelled'),
        lower(E'nevercancelled  '),
        lower(E'\t\tnevercancelled'),
        lower(E'nevercancelled\t\t'),
        lower(E'nevercancelled.'),
        lower(E'nevercancelled!'),
        lower(E'nevercancelled,'),
        lower(E'nevercancelled:'),
        lower(E'nevercancelled;'),
        lower(E'nevercancelled!!'),
        lower(E' nevercancelled.'),
        lower(E'(nevercancelled)'),
        lower(E'[nevercancelled]'),
        lower(E'never canceled'),
        lower(E'never  canceled'),
        lower(E'never\tcanceled'),
        lower(E'never\t\tcanceled'),
        lower(E'never-canceled'),
        lower(E'never--canceled'),
        lower(E'never_canceled'),
        lower(E'never__canceled'),
        lower(E'never - canceled'),
        lower(E'never -canceled'),
        lower(E'never- canceled'),
        lower(E'never.canceled'),
        lower(E'never..canceled'),
        lower(E'never/canceled'),
        lower(E'never//canceled'),
        lower(E'never|canceled'),
        lower(E'never||canceled'),
        lower(E'never:canceled'),
        lower(E'never::canceled'),
        lower(E'never;canceled'),
        lower(E'never;;canceled'),
        lower(E'never\\canceled'),
        lower(E'never\u000Bcanceled'),
        lower(E'never\fcanceled'),
        lower(E'never\rcanceled'),
        lower(E'nevercanceled'),
        lower(E'never\u00A0canceled'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E' never canceled'),
        lower(E'never canceled '),
        lower(E' never canceled '),
        lower(E'\tnever canceled'),
        lower(E'never canceled\t'),
        lower(E'\tnever canceled\t'),
        lower(E'\nnever canceled'),
        lower(E'never canceled\n'),
        lower(E'\nnever canceled\n'),
        lower(E'\rnever canceled'),
        lower(E'never canceled\r'),
        lower(E'\rnever canceled\r'),
        lower(E'\u000Bnever canceled'),
        lower(E'never canceled\u000B'),
        lower(E'\u000Bnever canceled\u000B'),
        lower(E'\fnever canceled'),
        lower(E'never canceled\f'),
        lower(E'\fnever canceled\f'),
        lower(E'\u00A0never canceled'),
        lower(E'never canceled\u00A0'),
        lower(E'\u00A0never canceled\u00A0'),
        lower(E'\tnever canceled\n'),
        lower(E'\nnever canceled\t'),
        lower(E'  never canceled'),
        lower(E'never canceled  '),
        lower(E'\t\tnever canceled'),
        lower(E'never canceled\t\t'),
        lower(E'never canceled.'),
        lower(E'never canceled!'),
        lower(E'never canceled,'),
        lower(E'never canceled:'),
        lower(E'never canceled;'),
        lower(E'never canceled!!'),
        lower(E' never canceled.'),
        lower(E'(never canceled)'),
        lower(E'[never canceled]'),
        lower(E' never-canceled'),
        lower(E'never-canceled '),
        lower(E' never-canceled '),
        lower(E'\tnever-canceled'),
        lower(E'never-canceled\t'),
        lower(E'\tnever-canceled\t'),
        lower(E'\nnever-canceled'),
        lower(E'never-canceled\n'),
        lower(E'\nnever-canceled\n'),
        lower(E'\rnever-canceled'),
        lower(E'never-canceled\r'),
        lower(E'\rnever-canceled\r'),
        lower(E'\u000Bnever-canceled'),
        lower(E'never-canceled\u000B'),
        lower(E'\u000Bnever-canceled\u000B'),
        lower(E'\fnever-canceled'),
        lower(E'never-canceled\f'),
        lower(E'\fnever-canceled\f'),
        lower(E'\u00A0never-canceled'),
        lower(E'never-canceled\u00A0'),
        lower(E'\u00A0never-canceled\u00A0'),
        lower(E'\tnever-canceled\n'),
        lower(E'\nnever-canceled\t'),
        lower(E'  never-canceled'),
        lower(E'never-canceled  '),
        lower(E'\t\tnever-canceled'),
        lower(E'never-canceled\t\t'),
        lower(E'never-canceled.'),
        lower(E'never-canceled!'),
        lower(E'never-canceled,'),
        lower(E'never-canceled:'),
        lower(E'never-canceled;'),
        lower(E'never-canceled!!'),
        lower(E' never-canceled.'),
        lower(E'(never-canceled)'),
        lower(E'[never-canceled]'),
        lower(E' never_canceled'),
        lower(E'never_canceled '),
        lower(E' never_canceled '),
        lower(E'\tnever_canceled'),
        lower(E'never_canceled\t'),
        lower(E'\tnever_canceled\t'),
        lower(E'\nnever_canceled'),
        lower(E'never_canceled\n'),
        lower(E'\nnever_canceled\n'),
        lower(E'\rnever_canceled'),
        lower(E'never_canceled\r'),
        lower(E'\rnever_canceled\r'),
        lower(E'\u000Bnever_canceled'),
        lower(E'never_canceled\u000B'),
        lower(E'\u000Bnever_canceled\u000B'),
        lower(E'\fnever_canceled'),
        lower(E'never_canceled\f'),
        lower(E'\fnever_canceled\f'),
        lower(E'\u00A0never_canceled'),
        lower(E'never_canceled\u00A0'),
        lower(E'\u00A0never_canceled\u00A0'),
        lower(E'\tnever_canceled\n'),
        lower(E'\nnever_canceled\t'),
        lower(E'  never_canceled'),
        lower(E'never_canceled  '),
        lower(E'\t\tnever_canceled'),
        lower(E'never_canceled\t\t'),
        lower(E'never_canceled.'),
        lower(E'never_canceled!'),
        lower(E'never_canceled,'),
        lower(E'never_canceled:'),
        lower(E'never_canceled;'),
        lower(E'never_canceled!!'),
        lower(E' never_canceled.'),
        lower(E'(never_canceled)'),
        lower(E'[never_canceled]'),
        lower(E' nevercanceled'),
        lower(E'nevercanceled '),
        lower(E' nevercanceled '),
        lower(E'\tnevercanceled'),
        lower(E'nevercanceled\t'),
        lower(E'\tnevercanceled\t'),
        lower(E'\nnevercanceled'),
        lower(E'nevercanceled\n'),
        lower(E'\nnevercanceled\n'),
        lower(E'\rnevercanceled'),
        lower(E'nevercanceled\r'),
        lower(E'\rnevercanceled\r'),
        lower(E'\u000Bnevercanceled'),
        lower(E'nevercanceled\u000B'),
        lower(E'\u000Bnevercanceled\u000B'),
        lower(E'\fnevercanceled'),
        lower(E'nevercanceled\f'),
        lower(E'\fnevercanceled\f'),
        lower(E'\u00A0nevercanceled'),
        lower(E'nevercanceled\u00A0'),
        lower(E'\u00A0nevercanceled\u00A0'),
        lower(E'\tnevercanceled\n'),
        lower(E'\nnevercanceled\t'),
        lower(E'  nevercanceled'),
        lower(E'nevercanceled  '),
        lower(E'\t\tnevercanceled'),
        lower(E'nevercanceled\t\t'),
        lower(E'nevercanceled.'),
        lower(E'nevercanceled!'),
        lower(E'nevercanceled,'),
        lower(E'nevercanceled:'),
        lower(E'nevercanceled;'),
        lower(E'nevercanceled!!'),
        lower(E' nevercanceled.'),
        lower(E'(nevercanceled)'),
        lower(E'[nevercanceled]'),
        lower(E'never cancellation'),
        lower(E'never  cancellation'),
        lower(E'never\tcancellation'),
        lower(E'never\t\tcancellation'),
        lower(E'never-cancellation'),
        lower(E'never--cancellation'),
        lower(E'never_cancellation'),
        lower(E'never__cancellation'),
        lower(E'never - cancellation'),
        lower(E'never -cancellation'),
        lower(E'never- cancellation'),
        lower(E'never.cancellation'),
        lower(E'never..cancellation'),
        lower(E'never/cancellation'),
        lower(E'never//cancellation'),
        lower(E'never|cancellation'),
        lower(E'never||cancellation'),
        lower(E'never:cancellation'),
        lower(E'never::cancellation'),
        lower(E'never;cancellation'),
        lower(E'never;;cancellation'),
        lower(E'never\\cancellation'),
        lower(E'never\u000Bcancellation'),
        lower(E'never\fcancellation'),
        lower(E'never\rcancellation'),
        lower(E'nevercancellation'),
        lower(E'never\u00A0cancellation'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52 \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32 \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF4E\uFF45\uFF56\uFF45\uFF52\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF2E\uFF25\uFF36\uFF25\uFF32\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E' never cancellation'),
        lower(E'never cancellation '),
        lower(E' never cancellation '),
        lower(E'\tnever cancellation'),
        lower(E'never cancellation\t'),
        lower(E'\tnever cancellation\t'),
        lower(E'\nnever cancellation'),
        lower(E'never cancellation\n'),
        lower(E'\nnever cancellation\n'),
        lower(E'\rnever cancellation'),
        lower(E'never cancellation\r'),
        lower(E'\rnever cancellation\r'),
        lower(E'\u000Bnever cancellation'),
        lower(E'never cancellation\u000B'),
        lower(E'\u000Bnever cancellation\u000B'),
        lower(E'\fnever cancellation'),
        lower(E'never cancellation\f'),
        lower(E'\fnever cancellation\f'),
        lower(E'\u00A0never cancellation'),
        lower(E'never cancellation\u00A0'),
        lower(E'\u00A0never cancellation\u00A0'),
        lower(E'\tnever cancellation\n'),
        lower(E'\nnever cancellation\t'),
        lower(E'  never cancellation'),
        lower(E'never cancellation  '),
        lower(E'\t\tnever cancellation'),
        lower(E'never cancellation\t\t'),
        lower(E'never cancellation.'),
        lower(E'never cancellation!'),
        lower(E'never cancellation,'),
        lower(E'never cancellation:'),
        lower(E'never cancellation;'),
        lower(E'never cancellation!!'),
        lower(E' never cancellation.'),
        lower(E'(never cancellation)'),
        lower(E'[never cancellation]'),
        lower(E' never-cancellation'),
        lower(E'never-cancellation '),
        lower(E' never-cancellation '),
        lower(E'\tnever-cancellation'),
        lower(E'never-cancellation\t'),
        lower(E'\tnever-cancellation\t'),
        lower(E'\nnever-cancellation'),
        lower(E'never-cancellation\n'),
        lower(E'\nnever-cancellation\n'),
        lower(E'\rnever-cancellation'),
        lower(E'never-cancellation\r'),
        lower(E'\rnever-cancellation\r'),
        lower(E'\u000Bnever-cancellation'),
        lower(E'never-cancellation\u000B'),
        lower(E'\u000Bnever-cancellation\u000B'),
        lower(E'\fnever-cancellation'),
        lower(E'never-cancellation\f'),
        lower(E'\fnever-cancellation\f'),
        lower(E'\u00A0never-cancellation'),
        lower(E'never-cancellation\u00A0'),
        lower(E'\u00A0never-cancellation\u00A0'),
        lower(E'\tnever-cancellation\n'),
        lower(E'\nnever-cancellation\t'),
        lower(E'  never-cancellation'),
        lower(E'never-cancellation  '),
        lower(E'\t\tnever-cancellation'),
        lower(E'never-cancellation\t\t'),
        lower(E'never-cancellation.'),
        lower(E'never-cancellation!'),
        lower(E'never-cancellation,'),
        lower(E'never-cancellation:'),
        lower(E'never-cancellation;'),
        lower(E'never-cancellation!!'),
        lower(E' never-cancellation.'),
        lower(E'(never-cancellation)'),
        lower(E'[never-cancellation]'),
        lower(E' never_cancellation'),
        lower(E'never_cancellation '),
        lower(E' never_cancellation '),
        lower(E'\tnever_cancellation'),
        lower(E'never_cancellation\t'),
        lower(E'\tnever_cancellation\t'),
        lower(E'\nnever_cancellation'),
        lower(E'never_cancellation\n'),
        lower(E'\nnever_cancellation\n'),
        lower(E'\rnever_cancellation'),
        lower(E'never_cancellation\r'),
        lower(E'\rnever_cancellation\r'),
        lower(E'\u000Bnever_cancellation'),
        lower(E'never_cancellation\u000B'),
        lower(E'\u000Bnever_cancellation\u000B'),
        lower(E'\fnever_cancellation'),
        lower(E'never_cancellation\f'),
        lower(E'\fnever_cancellation\f'),
        lower(E'\u00A0never_cancellation'),
        lower(E'never_cancellation\u00A0'),
        lower(E'\u00A0never_cancellation\u00A0'),
        lower(E'\tnever_cancellation\n'),
        lower(E'\nnever_cancellation\t'),
        lower(E'  never_cancellation'),
        lower(E'never_cancellation  '),
        lower(E'\t\tnever_cancellation'),
        lower(E'never_cancellation\t\t'),
        lower(E'never_cancellation.'),
        lower(E'never_cancellation!'),
        lower(E'never_cancellation,'),
        lower(E'never_cancellation:'),
        lower(E'never_cancellation;'),
        lower(E'never_cancellation!!'),
        lower(E' never_cancellation.'),
        lower(E'(never_cancellation)'),
        lower(E'[never_cancellation]'),
        lower(E' nevercancellation'),
        lower(E'nevercancellation '),
        lower(E' nevercancellation '),
        lower(E'\tnevercancellation'),
        lower(E'nevercancellation\t'),
        lower(E'\tnevercancellation\t'),
        lower(E'\nnevercancellation'),
        lower(E'nevercancellation\n'),
        lower(E'\nnevercancellation\n'),
        lower(E'\rnevercancellation'),
        lower(E'nevercancellation\r'),
        lower(E'\rnevercancellation\r'),
        lower(E'\u000Bnevercancellation'),
        lower(E'nevercancellation\u000B'),
        lower(E'\u000Bnevercancellation\u000B'),
        lower(E'\fnevercancellation'),
        lower(E'nevercancellation\f'),
        lower(E'\fnevercancellation\f'),
        lower(E'\u00A0nevercancellation'),
        lower(E'nevercancellation\u00A0'),
        lower(E'\u00A0nevercancellation\u00A0'),
        lower(E'\tnevercancellation\n'),
        lower(E'\nnevercancellation\t'),
        lower(E'  nevercancellation'),
        lower(E'nevercancellation  '),
        lower(E'\t\tnevercancellation'),
        lower(E'nevercancellation\t\t'),
        lower(E'nevercancellation.'),
        lower(E'nevercancellation!'),
        lower(E'nevercancellation,'),
        lower(E'nevercancellation:'),
        lower(E'nevercancellation;'),
        lower(E'nevercancellation!!'),
        lower(E' nevercancellation.'),
        lower(E'(nevercancellation)'),
        lower(E'[nevercancellation]'),
        lower(E'un cancelled'),
        lower(E'un  cancelled'),
        lower(E'un\tcancelled'),
        lower(E'un\t\tcancelled'),
        lower(E'un-cancelled'),
        lower(E'un--cancelled'),
        lower(E'un_cancelled'),
        lower(E'un__cancelled'),
        lower(E'un - cancelled'),
        lower(E'un -cancelled'),
        lower(E'un- cancelled'),
        lower(E'un.cancelled'),
        lower(E'un..cancelled'),
        lower(E'un/cancelled'),
        lower(E'un//cancelled'),
        lower(E'un|cancelled'),
        lower(E'un||cancelled'),
        lower(E'un:cancelled'),
        lower(E'un::cancelled'),
        lower(E'un;cancelled'),
        lower(E'un;;cancelled'),
        lower(E'un\\cancelled'),
        lower(E'un\u000Bcancelled'),
        lower(E'un\fcancelled'),
        lower(E'un\rcancelled'),
        lower(E'uncancelled'),
        lower(E'un\u00A0cancelled'),
        lower(E'\uFF55\uFF4E\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF25\uFF24'),
        lower(E' un cancelled'),
        lower(E'un cancelled '),
        lower(E' un cancelled '),
        lower(E'\tun cancelled'),
        lower(E'un cancelled\t'),
        lower(E'\tun cancelled\t'),
        lower(E'\nun cancelled'),
        lower(E'un cancelled\n'),
        lower(E'\nun cancelled\n'),
        lower(E'\run cancelled'),
        lower(E'un cancelled\r'),
        lower(E'\run cancelled\r'),
        lower(E'\u000Bun cancelled'),
        lower(E'un cancelled\u000B'),
        lower(E'\u000Bun cancelled\u000B'),
        lower(E'\fun cancelled'),
        lower(E'un cancelled\f'),
        lower(E'\fun cancelled\f'),
        lower(E'\u00A0un cancelled'),
        lower(E'un cancelled\u00A0'),
        lower(E'\u00A0un cancelled\u00A0'),
        lower(E'\tun cancelled\n'),
        lower(E'\nun cancelled\t'),
        lower(E'  un cancelled'),
        lower(E'un cancelled  '),
        lower(E'\t\tun cancelled'),
        lower(E'un cancelled\t\t'),
        lower(E'un cancelled.'),
        lower(E'un cancelled!'),
        lower(E'un cancelled,'),
        lower(E'un cancelled:'),
        lower(E'un cancelled;'),
        lower(E'un cancelled!!'),
        lower(E' un cancelled.'),
        lower(E'(un cancelled)'),
        lower(E'[un cancelled]'),
        lower(E' un-cancelled'),
        lower(E'un-cancelled '),
        lower(E' un-cancelled '),
        lower(E'\tun-cancelled'),
        lower(E'un-cancelled\t'),
        lower(E'\tun-cancelled\t'),
        lower(E'\nun-cancelled'),
        lower(E'un-cancelled\n'),
        lower(E'\nun-cancelled\n'),
        lower(E'\run-cancelled'),
        lower(E'un-cancelled\r'),
        lower(E'\run-cancelled\r'),
        lower(E'\u000Bun-cancelled'),
        lower(E'un-cancelled\u000B'),
        lower(E'\u000Bun-cancelled\u000B'),
        lower(E'\fun-cancelled'),
        lower(E'un-cancelled\f'),
        lower(E'\fun-cancelled\f'),
        lower(E'\u00A0un-cancelled'),
        lower(E'un-cancelled\u00A0'),
        lower(E'\u00A0un-cancelled\u00A0'),
        lower(E'\tun-cancelled\n'),
        lower(E'\nun-cancelled\t'),
        lower(E'  un-cancelled'),
        lower(E'un-cancelled  '),
        lower(E'\t\tun-cancelled'),
        lower(E'un-cancelled\t\t'),
        lower(E'un-cancelled.'),
        lower(E'un-cancelled!'),
        lower(E'un-cancelled,'),
        lower(E'un-cancelled:'),
        lower(E'un-cancelled;'),
        lower(E'un-cancelled!!'),
        lower(E' un-cancelled.'),
        lower(E'(un-cancelled)'),
        lower(E'[un-cancelled]'),
        lower(E' un_cancelled'),
        lower(E'un_cancelled '),
        lower(E' un_cancelled '),
        lower(E'\tun_cancelled'),
        lower(E'un_cancelled\t'),
        lower(E'\tun_cancelled\t'),
        lower(E'\nun_cancelled'),
        lower(E'un_cancelled\n'),
        lower(E'\nun_cancelled\n'),
        lower(E'\run_cancelled'),
        lower(E'un_cancelled\r'),
        lower(E'\run_cancelled\r'),
        lower(E'\u000Bun_cancelled'),
        lower(E'un_cancelled\u000B'),
        lower(E'\u000Bun_cancelled\u000B'),
        lower(E'\fun_cancelled'),
        lower(E'un_cancelled\f'),
        lower(E'\fun_cancelled\f'),
        lower(E'\u00A0un_cancelled'),
        lower(E'un_cancelled\u00A0'),
        lower(E'\u00A0un_cancelled\u00A0'),
        lower(E'\tun_cancelled\n'),
        lower(E'\nun_cancelled\t'),
        lower(E'  un_cancelled'),
        lower(E'un_cancelled  '),
        lower(E'\t\tun_cancelled'),
        lower(E'un_cancelled\t\t'),
        lower(E'un_cancelled.'),
        lower(E'un_cancelled!'),
        lower(E'un_cancelled,'),
        lower(E'un_cancelled:'),
        lower(E'un_cancelled;'),
        lower(E'un_cancelled!!'),
        lower(E' un_cancelled.'),
        lower(E'(un_cancelled)'),
        lower(E'[un_cancelled]'),
        lower(E' uncancelled'),
        lower(E'uncancelled '),
        lower(E' uncancelled '),
        lower(E'\tuncancelled'),
        lower(E'uncancelled\t'),
        lower(E'\tuncancelled\t'),
        lower(E'\nuncancelled'),
        lower(E'uncancelled\n'),
        lower(E'\nuncancelled\n'),
        lower(E'\runcancelled'),
        lower(E'uncancelled\r'),
        lower(E'\runcancelled\r'),
        lower(E'\u000Buncancelled'),
        lower(E'uncancelled\u000B'),
        lower(E'\u000Buncancelled\u000B'),
        lower(E'\funcancelled'),
        lower(E'uncancelled\f'),
        lower(E'\funcancelled\f'),
        lower(E'\u00A0uncancelled'),
        lower(E'uncancelled\u00A0'),
        lower(E'\u00A0uncancelled\u00A0'),
        lower(E'\tuncancelled\n'),
        lower(E'\nuncancelled\t'),
        lower(E'  uncancelled'),
        lower(E'uncancelled  '),
        lower(E'\t\tuncancelled'),
        lower(E'uncancelled\t\t'),
        lower(E'uncancelled.'),
        lower(E'uncancelled!'),
        lower(E'uncancelled,'),
        lower(E'uncancelled:'),
        lower(E'uncancelled;'),
        lower(E'uncancelled!!'),
        lower(E' uncancelled.'),
        lower(E'(uncancelled)'),
        lower(E'[uncancelled]'),
        lower(E'un canceled'),
        lower(E'un  canceled'),
        lower(E'un\tcanceled'),
        lower(E'un\t\tcanceled'),
        lower(E'un-canceled'),
        lower(E'un--canceled'),
        lower(E'un_canceled'),
        lower(E'un__canceled'),
        lower(E'un - canceled'),
        lower(E'un -canceled'),
        lower(E'un- canceled'),
        lower(E'un.canceled'),
        lower(E'un..canceled'),
        lower(E'un/canceled'),
        lower(E'un//canceled'),
        lower(E'un|canceled'),
        lower(E'un||canceled'),
        lower(E'un:canceled'),
        lower(E'un::canceled'),
        lower(E'un;canceled'),
        lower(E'un;;canceled'),
        lower(E'un\\canceled'),
        lower(E'un\u000Bcanceled'),
        lower(E'un\fcanceled'),
        lower(E'un\rcanceled'),
        lower(E'uncanceled'),
        lower(E'un\u00A0canceled'),
        lower(E'\uFF55\uFF4E\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E'\uFF55\uFF4E\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF45\uFF44'),
        lower(E'\uFF35\uFF2E\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF25\uFF24'),
        lower(E' un canceled'),
        lower(E'un canceled '),
        lower(E' un canceled '),
        lower(E'\tun canceled'),
        lower(E'un canceled\t'),
        lower(E'\tun canceled\t'),
        lower(E'\nun canceled'),
        lower(E'un canceled\n'),
        lower(E'\nun canceled\n'),
        lower(E'\run canceled'),
        lower(E'un canceled\r'),
        lower(E'\run canceled\r'),
        lower(E'\u000Bun canceled'),
        lower(E'un canceled\u000B'),
        lower(E'\u000Bun canceled\u000B'),
        lower(E'\fun canceled'),
        lower(E'un canceled\f'),
        lower(E'\fun canceled\f'),
        lower(E'\u00A0un canceled'),
        lower(E'un canceled\u00A0'),
        lower(E'\u00A0un canceled\u00A0'),
        lower(E'\tun canceled\n'),
        lower(E'\nun canceled\t'),
        lower(E'  un canceled'),
        lower(E'un canceled  '),
        lower(E'\t\tun canceled'),
        lower(E'un canceled\t\t'),
        lower(E'un canceled.'),
        lower(E'un canceled!'),
        lower(E'un canceled,'),
        lower(E'un canceled:'),
        lower(E'un canceled;'),
        lower(E'un canceled!!'),
        lower(E' un canceled.'),
        lower(E'(un canceled)'),
        lower(E'[un canceled]'),
        lower(E' un-canceled'),
        lower(E'un-canceled '),
        lower(E' un-canceled '),
        lower(E'\tun-canceled'),
        lower(E'un-canceled\t'),
        lower(E'\tun-canceled\t'),
        lower(E'\nun-canceled'),
        lower(E'un-canceled\n'),
        lower(E'\nun-canceled\n'),
        lower(E'\run-canceled'),
        lower(E'un-canceled\r'),
        lower(E'\run-canceled\r'),
        lower(E'\u000Bun-canceled'),
        lower(E'un-canceled\u000B'),
        lower(E'\u000Bun-canceled\u000B'),
        lower(E'\fun-canceled'),
        lower(E'un-canceled\f'),
        lower(E'\fun-canceled\f'),
        lower(E'\u00A0un-canceled'),
        lower(E'un-canceled\u00A0'),
        lower(E'\u00A0un-canceled\u00A0'),
        lower(E'\tun-canceled\n'),
        lower(E'\nun-canceled\t'),
        lower(E'  un-canceled'),
        lower(E'un-canceled  '),
        lower(E'\t\tun-canceled'),
        lower(E'un-canceled\t\t'),
        lower(E'un-canceled.'),
        lower(E'un-canceled!'),
        lower(E'un-canceled,'),
        lower(E'un-canceled:'),
        lower(E'un-canceled;'),
        lower(E'un-canceled!!'),
        lower(E' un-canceled.'),
        lower(E'(un-canceled)'),
        lower(E'[un-canceled]'),
        lower(E' un_canceled'),
        lower(E'un_canceled '),
        lower(E' un_canceled '),
        lower(E'\tun_canceled'),
        lower(E'un_canceled\t'),
        lower(E'\tun_canceled\t'),
        lower(E'\nun_canceled'),
        lower(E'un_canceled\n'),
        lower(E'\nun_canceled\n'),
        lower(E'\run_canceled'),
        lower(E'un_canceled\r'),
        lower(E'\run_canceled\r'),
        lower(E'\u000Bun_canceled'),
        lower(E'un_canceled\u000B'),
        lower(E'\u000Bun_canceled\u000B'),
        lower(E'\fun_canceled'),
        lower(E'un_canceled\f'),
        lower(E'\fun_canceled\f'),
        lower(E'\u00A0un_canceled'),
        lower(E'un_canceled\u00A0'),
        lower(E'\u00A0un_canceled\u00A0'),
        lower(E'\tun_canceled\n'),
        lower(E'\nun_canceled\t'),
        lower(E'  un_canceled'),
        lower(E'un_canceled  '),
        lower(E'\t\tun_canceled'),
        lower(E'un_canceled\t\t'),
        lower(E'un_canceled.'),
        lower(E'un_canceled!'),
        lower(E'un_canceled,'),
        lower(E'un_canceled:'),
        lower(E'un_canceled;'),
        lower(E'un_canceled!!'),
        lower(E' un_canceled.'),
        lower(E'(un_canceled)'),
        lower(E'[un_canceled]'),
        lower(E' uncanceled'),
        lower(E'uncanceled '),
        lower(E' uncanceled '),
        lower(E'\tuncanceled'),
        lower(E'uncanceled\t'),
        lower(E'\tuncanceled\t'),
        lower(E'\nuncanceled'),
        lower(E'uncanceled\n'),
        lower(E'\nuncanceled\n'),
        lower(E'\runcanceled'),
        lower(E'uncanceled\r'),
        lower(E'\runcanceled\r'),
        lower(E'\u000Buncanceled'),
        lower(E'uncanceled\u000B'),
        lower(E'\u000Buncanceled\u000B'),
        lower(E'\funcanceled'),
        lower(E'uncanceled\f'),
        lower(E'\funcanceled\f'),
        lower(E'\u00A0uncanceled'),
        lower(E'uncanceled\u00A0'),
        lower(E'\u00A0uncanceled\u00A0'),
        lower(E'\tuncanceled\n'),
        lower(E'\nuncanceled\t'),
        lower(E'  uncanceled'),
        lower(E'uncanceled  '),
        lower(E'\t\tuncanceled'),
        lower(E'uncanceled\t\t'),
        lower(E'uncanceled.'),
        lower(E'uncanceled!'),
        lower(E'uncanceled,'),
        lower(E'uncanceled:'),
        lower(E'uncanceled;'),
        lower(E'uncanceled!!'),
        lower(E' uncanceled.'),
        lower(E'(uncanceled)'),
        lower(E'[uncanceled]'),
        lower(E'un cancellation'),
        lower(E'un  cancellation'),
        lower(E'un\tcancellation'),
        lower(E'un\t\tcancellation'),
        lower(E'un-cancellation'),
        lower(E'un--cancellation'),
        lower(E'un_cancellation'),
        lower(E'un__cancellation'),
        lower(E'un - cancellation'),
        lower(E'un -cancellation'),
        lower(E'un- cancellation'),
        lower(E'un.cancellation'),
        lower(E'un..cancellation'),
        lower(E'un/cancellation'),
        lower(E'un//cancellation'),
        lower(E'un|cancellation'),
        lower(E'un||cancellation'),
        lower(E'un:cancellation'),
        lower(E'un::cancellation'),
        lower(E'un;cancellation'),
        lower(E'un;;cancellation'),
        lower(E'un\\cancellation'),
        lower(E'un\u000Bcancellation'),
        lower(E'un\fcancellation'),
        lower(E'un\rcancellation'),
        lower(E'uncancellation'),
        lower(E'un\u00A0cancellation'),
        lower(E'\uFF55\uFF4E\u3000\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\u3000\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E \uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E \uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E\uFF0D\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\uFF0D\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E-\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E-\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E\uFF3F\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\uFF3F\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E_\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E_\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E'\uFF55\uFF4E\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF4C\uFF4C\uFF41\uFF54\uFF49\uFF4F\uFF4E'),
        lower(E'\uFF35\uFF2E\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF2C\uFF2C\uFF21\uFF34\uFF29\uFF2F\uFF2E'),
        lower(E' un cancellation'),
        lower(E'un cancellation '),
        lower(E' un cancellation '),
        lower(E'\tun cancellation'),
        lower(E'un cancellation\t'),
        lower(E'\tun cancellation\t'),
        lower(E'\nun cancellation'),
        lower(E'un cancellation\n'),
        lower(E'\nun cancellation\n'),
        lower(E'\run cancellation'),
        lower(E'un cancellation\r'),
        lower(E'\run cancellation\r'),
        lower(E'\u000Bun cancellation'),
        lower(E'un cancellation\u000B'),
        lower(E'\u000Bun cancellation\u000B'),
        lower(E'\fun cancellation'),
        lower(E'un cancellation\f'),
        lower(E'\fun cancellation\f'),
        lower(E'\u00A0un cancellation'),
        lower(E'un cancellation\u00A0'),
        lower(E'\u00A0un cancellation\u00A0'),
        lower(E'\tun cancellation\n'),
        lower(E'\nun cancellation\t'),
        lower(E'  un cancellation'),
        lower(E'un cancellation  '),
        lower(E'\t\tun cancellation'),
        lower(E'un cancellation\t\t'),
        lower(E'un cancellation.'),
        lower(E'un cancellation!'),
        lower(E'un cancellation,'),
        lower(E'un cancellation:'),
        lower(E'un cancellation;'),
        lower(E'un cancellation!!'),
        lower(E' un cancellation.'),
        lower(E'(un cancellation)'),
        lower(E'[un cancellation]'),
        lower(E' un-cancellation'),
        lower(E'un-cancellation '),
        lower(E' un-cancellation '),
        lower(E'\tun-cancellation'),
        lower(E'un-cancellation\t'),
        lower(E'\tun-cancellation\t'),
        lower(E'\nun-cancellation'),
        lower(E'un-cancellation\n'),
        lower(E'\nun-cancellation\n'),
        lower(E'\run-cancellation'),
        lower(E'un-cancellation\r'),
        lower(E'\run-cancellation\r'),
        lower(E'\u000Bun-cancellation'),
        lower(E'un-cancellation\u000B'),
        lower(E'\u000Bun-cancellation\u000B'),
        lower(E'\fun-cancellation'),
        lower(E'un-cancellation\f'),
        lower(E'\fun-cancellation\f'),
        lower(E'\u00A0un-cancellation'),
        lower(E'un-cancellation\u00A0'),
        lower(E'\u00A0un-cancellation\u00A0'),
        lower(E'\tun-cancellation\n'),
        lower(E'\nun-cancellation\t'),
        lower(E'  un-cancellation'),
        lower(E'un-cancellation  '),
        lower(E'\t\tun-cancellation'),
        lower(E'un-cancellation\t\t'),
        lower(E'un-cancellation.'),
        lower(E'un-cancellation!'),
        lower(E'un-cancellation,'),
        lower(E'un-cancellation:'),
        lower(E'un-cancellation;'),
        lower(E'un-cancellation!!'),
        lower(E' un-cancellation.'),
        lower(E'(un-cancellation)'),
        lower(E'[un-cancellation]'),
        lower(E' un_cancellation'),
        lower(E'un_cancellation '),
        lower(E' un_cancellation '),
        lower(E'\tun_cancellation'),
        lower(E'un_cancellation\t'),
        lower(E'\tun_cancellation\t'),
        lower(E'\nun_cancellation'),
        lower(E'un_cancellation\n'),
        lower(E'\nun_cancellation\n'),
        lower(E'\run_cancellation'),
        lower(E'un_cancellation\r'),
        lower(E'\run_cancellation\r'),
        lower(E'\u000Bun_cancellation'),
        lower(E'un_cancellation\u000B'),
        lower(E'\u000Bun_cancellation\u000B'),
        lower(E'\fun_cancellation'),
        lower(E'un_cancellation\f'),
        lower(E'\fun_cancellation\f'),
        lower(E'\u00A0un_cancellation'),
        lower(E'un_cancellation\u00A0'),
        lower(E'\u00A0un_cancellation\u00A0'),
        lower(E'\tun_cancellation\n'),
        lower(E'\nun_cancellation\t'),
        lower(E'  un_cancellation'),
        lower(E'un_cancellation  '),
        lower(E'\t\tun_cancellation'),
        lower(E'un_cancellation\t\t'),
        lower(E'un_cancellation.'),
        lower(E'un_cancellation!'),
        lower(E'un_cancellation,'),
        lower(E'un_cancellation:'),
        lower(E'un_cancellation;'),
        lower(E'un_cancellation!!'),
        lower(E' un_cancellation.'),
        lower(E'(un_cancellation)'),
        lower(E'[un_cancellation]'),
        lower(E' uncancellation'),
        lower(E'uncancellation '),
        lower(E' uncancellation '),
        lower(E'\tuncancellation'),
        lower(E'uncancellation\t'),
        lower(E'\tuncancellation\t'),
        lower(E'\nuncancellation'),
        lower(E'uncancellation\n'),
        lower(E'\nuncancellation\n'),
        lower(E'\runcancellation'),
        lower(E'uncancellation\r'),
        lower(E'\runcancellation\r'),
        lower(E'\u000Buncancellation'),
        lower(E'uncancellation\u000B'),
        lower(E'\u000Buncancellation\u000B'),
        lower(E'\funcancellation'),
        lower(E'uncancellation\f'),
        lower(E'\funcancellation\f'),
        lower(E'\u00A0uncancellation'),
        lower(E'uncancellation\u00A0'),
        lower(E'\u00A0uncancellation\u00A0'),
        lower(E'\tuncancellation\n'),
        lower(E'\nuncancellation\t'),
        lower(E'  uncancellation'),
        lower(E'uncancellation  '),
        lower(E'\t\tuncancellation'),
        lower(E'uncancellation\t\t'),
        lower(E'uncancellation.'),
        lower(E'uncancellation!'),
        lower(E'uncancellation,'),
        lower(E'uncancellation:'),
        lower(E'uncancellation;'),
        lower(E'uncancellation!!'),
        lower(E' uncancellation.'),
        lower(E'(uncancellation)'),
        lower(E'[uncancellation]'),
        lower(E'final call'),
        lower(E'final  call'),
        lower(E'final\tcall'),
        lower(E'final\t\tcall'),
        lower(E'final-call'),
        lower(E'final--call'),
        lower(E'final_call'),
        lower(E'final__call'),
        lower(E'final - call'),
        lower(E'final -call'),
        lower(E'final- call'),
        lower(E'final.call'),
        lower(E'final..call'),
        lower(E'final/call'),
        lower(E'final//call'),
        lower(E'final|call'),
        lower(E'final||call'),
        lower(E'final:call'),
        lower(E'final::call'),
        lower(E'final;call'),
        lower(E'final;;call'),
        lower(E'final\\call'),
        lower(E'final\u000Bcall'),
        lower(E'final\fcall'),
        lower(E'final\rcall'),
        lower(E'finalcall'),
        lower(E'final\u00A0call'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\u3000\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\u3000\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C \uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C \uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\uFF0D\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\uFF0D\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C-\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C-\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\uFF3F\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\uFF3F\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C_\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C_\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E'\uFF46\uFF49\uFF4E\uFF41\uFF4C\uFF43\uFF41\uFF4C\uFF4C'),
        lower(E'\uFF26\uFF29\uFF2E\uFF21\uFF2C\uFF23\uFF21\uFF2C\uFF2C'),
        lower(E' final call'),
        lower(E'final call '),
        lower(E' final call '),
        lower(E'\tfinal call'),
        lower(E'final call\t'),
        lower(E'\tfinal call\t'),
        lower(E'\nfinal call'),
        lower(E'final call\n'),
        lower(E'\nfinal call\n'),
        lower(E'\rfinal call'),
        lower(E'final call\r'),
        lower(E'\rfinal call\r'),
        lower(E'\u000Bfinal call'),
        lower(E'final call\u000B'),
        lower(E'\u000Bfinal call\u000B'),
        lower(E'\ffinal call'),
        lower(E'final call\f'),
        lower(E'\ffinal call\f'),
        lower(E'\u00A0final call'),
        lower(E'final call\u00A0'),
        lower(E'\u00A0final call\u00A0'),
        lower(E'\tfinal call\n'),
        lower(E'\nfinal call\t'),
        lower(E'  final call'),
        lower(E'final call  '),
        lower(E'\t\tfinal call'),
        lower(E'final call\t\t'),
        lower(E'final call.'),
        lower(E'final call!'),
        lower(E'final call,'),
        lower(E'final call:'),
        lower(E'final call;'),
        lower(E'final call!!'),
        lower(E' final call.'),
        lower(E'(final call)'),
        lower(E'[final call]'),
        lower(E' final-call'),
        lower(E'final-call '),
        lower(E' final-call '),
        lower(E'\tfinal-call'),
        lower(E'final-call\t'),
        lower(E'\tfinal-call\t'),
        lower(E'\nfinal-call'),
        lower(E'final-call\n'),
        lower(E'\nfinal-call\n'),
        lower(E'\rfinal-call'),
        lower(E'final-call\r'),
        lower(E'\rfinal-call\r'),
        lower(E'\u000Bfinal-call'),
        lower(E'final-call\u000B'),
        lower(E'\u000Bfinal-call\u000B'),
        lower(E'\ffinal-call'),
        lower(E'final-call\f'),
        lower(E'\ffinal-call\f'),
        lower(E'\u00A0final-call'),
        lower(E'final-call\u00A0'),
        lower(E'\u00A0final-call\u00A0'),
        lower(E'\tfinal-call\n'),
        lower(E'\nfinal-call\t'),
        lower(E'  final-call'),
        lower(E'final-call  '),
        lower(E'\t\tfinal-call'),
        lower(E'final-call\t\t'),
        lower(E'final-call.'),
        lower(E'final-call!'),
        lower(E'final-call,'),
        lower(E'final-call:'),
        lower(E'final-call;'),
        lower(E'final-call!!'),
        lower(E' final-call.'),
        lower(E'(final-call)'),
        lower(E'[final-call]'),
        lower(E' final_call'),
        lower(E'final_call '),
        lower(E' final_call '),
        lower(E'\tfinal_call'),
        lower(E'final_call\t'),
        lower(E'\tfinal_call\t'),
        lower(E'\nfinal_call'),
        lower(E'final_call\n'),
        lower(E'\nfinal_call\n'),
        lower(E'\rfinal_call'),
        lower(E'final_call\r'),
        lower(E'\rfinal_call\r'),
        lower(E'\u000Bfinal_call'),
        lower(E'final_call\u000B'),
        lower(E'\u000Bfinal_call\u000B'),
        lower(E'\ffinal_call'),
        lower(E'final_call\f'),
        lower(E'\ffinal_call\f'),
        lower(E'\u00A0final_call'),
        lower(E'final_call\u00A0'),
        lower(E'\u00A0final_call\u00A0'),
        lower(E'\tfinal_call\n'),
        lower(E'\nfinal_call\t'),
        lower(E'  final_call'),
        lower(E'final_call  '),
        lower(E'\t\tfinal_call'),
        lower(E'final_call\t\t'),
        lower(E'final_call.'),
        lower(E'final_call!'),
        lower(E'final_call,'),
        lower(E'final_call:'),
        lower(E'final_call;'),
        lower(E'final_call!!'),
        lower(E' final_call.'),
        lower(E'(final_call)'),
        lower(E'[final_call]'),
        lower(E' finalcall'),
        lower(E'finalcall '),
        lower(E' finalcall '),
        lower(E'\tfinalcall'),
        lower(E'finalcall\t'),
        lower(E'\tfinalcall\t'),
        lower(E'\nfinalcall'),
        lower(E'finalcall\n'),
        lower(E'\nfinalcall\n'),
        lower(E'\rfinalcall'),
        lower(E'finalcall\r'),
        lower(E'\rfinalcall\r'),
        lower(E'\u000Bfinalcall'),
        lower(E'finalcall\u000B'),
        lower(E'\u000Bfinalcall\u000B'),
        lower(E'\ffinalcall'),
        lower(E'finalcall\f'),
        lower(E'\ffinalcall\f'),
        lower(E'\u00A0finalcall'),
        lower(E'finalcall\u00A0'),
        lower(E'\u00A0finalcall\u00A0'),
        lower(E'\tfinalcall\n'),
        lower(E'\nfinalcall\t'),
        lower(E'  finalcall'),
        lower(E'finalcall  '),
        lower(E'\t\tfinalcall'),
        lower(E'finalcall\t\t'),
        lower(E'finalcall.'),
        lower(E'finalcall!'),
        lower(E'finalcall,'),
        lower(E'finalcall:'),
        lower(E'finalcall;'),
        lower(E'finalcall!!'),
        lower(E' finalcall.'),
        lower(E'(finalcall)'),
        lower(E'[finalcall]'),
        lower(E'last chance'),
        lower(E'last  chance'),
        lower(E'last\tchance'),
        lower(E'last\t\tchance'),
        lower(E'last-chance'),
        lower(E'last--chance'),
        lower(E'last_chance'),
        lower(E'last__chance'),
        lower(E'last - chance'),
        lower(E'last -chance'),
        lower(E'last- chance'),
        lower(E'last.chance'),
        lower(E'last..chance'),
        lower(E'last/chance'),
        lower(E'last//chance'),
        lower(E'last|chance'),
        lower(E'last||chance'),
        lower(E'last:chance'),
        lower(E'last::chance'),
        lower(E'last;chance'),
        lower(E'last;;chance'),
        lower(E'last\\chance'),
        lower(E'last\u000Bchance'),
        lower(E'last\fchance'),
        lower(E'last\rchance'),
        lower(E'lastchance'),
        lower(E'last\u00A0chance'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\u3000\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\u3000\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54 \uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34 \uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\uFF0D\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\uFF0D\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54-\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34-\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\uFF3F\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\uFF3F\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54_\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34_\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E'\uFF4C\uFF41\uFF53\uFF54\uFF43\uFF48\uFF41\uFF4E\uFF43\uFF45'),
        lower(E'\uFF2C\uFF21\uFF33\uFF34\uFF23\uFF28\uFF21\uFF2E\uFF23\uFF25'),
        lower(E' last chance'),
        lower(E'last chance '),
        lower(E' last chance '),
        lower(E'\tlast chance'),
        lower(E'last chance\t'),
        lower(E'\tlast chance\t'),
        lower(E'\nlast chance'),
        lower(E'last chance\n'),
        lower(E'\nlast chance\n'),
        lower(E'\rlast chance'),
        lower(E'last chance\r'),
        lower(E'\rlast chance\r'),
        lower(E'\u000Blast chance'),
        lower(E'last chance\u000B'),
        lower(E'\u000Blast chance\u000B'),
        lower(E'\flast chance'),
        lower(E'last chance\f'),
        lower(E'\flast chance\f'),
        lower(E'\u00A0last chance'),
        lower(E'last chance\u00A0'),
        lower(E'\u00A0last chance\u00A0'),
        lower(E'\tlast chance\n'),
        lower(E'\nlast chance\t'),
        lower(E'  last chance'),
        lower(E'last chance  '),
        lower(E'\t\tlast chance'),
        lower(E'last chance\t\t'),
        lower(E'last chance.'),
        lower(E'last chance!'),
        lower(E'last chance,'),
        lower(E'last chance:'),
        lower(E'last chance;'),
        lower(E'last chance!!'),
        lower(E' last chance.'),
        lower(E'(last chance)'),
        lower(E'[last chance]'),
        lower(E' last-chance'),
        lower(E'last-chance '),
        lower(E' last-chance '),
        lower(E'\tlast-chance'),
        lower(E'last-chance\t'),
        lower(E'\tlast-chance\t'),
        lower(E'\nlast-chance'),
        lower(E'last-chance\n'),
        lower(E'\nlast-chance\n'),
        lower(E'\rlast-chance'),
        lower(E'last-chance\r'),
        lower(E'\rlast-chance\r'),
        lower(E'\u000Blast-chance'),
        lower(E'last-chance\u000B'),
        lower(E'\u000Blast-chance\u000B'),
        lower(E'\flast-chance'),
        lower(E'last-chance\f'),
        lower(E'\flast-chance\f'),
        lower(E'\u00A0last-chance'),
        lower(E'last-chance\u00A0'),
        lower(E'\u00A0last-chance\u00A0'),
        lower(E'\tlast-chance\n'),
        lower(E'\nlast-chance\t'),
        lower(E'  last-chance'),
        lower(E'last-chance  '),
        lower(E'\t\tlast-chance'),
        lower(E'last-chance\t\t'),
        lower(E'last-chance.'),
        lower(E'last-chance!'),
        lower(E'last-chance,'),
        lower(E'last-chance:'),
        lower(E'last-chance;'),
        lower(E'last-chance!!'),
        lower(E' last-chance.'),
        lower(E'(last-chance)'),
        lower(E'[last-chance]'),
        lower(E' last_chance'),
        lower(E'last_chance '),
        lower(E' last_chance '),
        lower(E'\tlast_chance'),
        lower(E'last_chance\t'),
        lower(E'\tlast_chance\t'),
        lower(E'\nlast_chance'),
        lower(E'last_chance\n'),
        lower(E'\nlast_chance\n'),
        lower(E'\rlast_chance'),
        lower(E'last_chance\r'),
        lower(E'\rlast_chance\r'),
        lower(E'\u000Blast_chance'),
        lower(E'last_chance\u000B'),
        lower(E'\u000Blast_chance\u000B'),
        lower(E'\flast_chance'),
        lower(E'last_chance\f'),
        lower(E'\flast_chance\f'),
        lower(E'\u00A0last_chance'),
        lower(E'last_chance\u00A0'),
        lower(E'\u00A0last_chance\u00A0'),
        lower(E'\tlast_chance\n'),
        lower(E'\nlast_chance\t'),
        lower(E'  last_chance'),
        lower(E'last_chance  '),
        lower(E'\t\tlast_chance'),
        lower(E'last_chance\t\t'),
        lower(E'last_chance.'),
        lower(E'last_chance!'),
        lower(E'last_chance,'),
        lower(E'last_chance:'),
        lower(E'last_chance;'),
        lower(E'last_chance!!'),
        lower(E' last_chance.'),
        lower(E'(last_chance)'),
        lower(E'[last_chance]'),
        lower(E' lastchance'),
        lower(E'lastchance '),
        lower(E' lastchance '),
        lower(E'\tlastchance'),
        lower(E'lastchance\t'),
        lower(E'\tlastchance\t'),
        lower(E'\nlastchance'),
        lower(E'lastchance\n'),
        lower(E'\nlastchance\n'),
        lower(E'\rlastchance'),
        lower(E'lastchance\r'),
        lower(E'\rlastchance\r'),
        lower(E'\u000Blastchance'),
        lower(E'lastchance\u000B'),
        lower(E'\u000Blastchance\u000B'),
        lower(E'\flastchance'),
        lower(E'lastchance\f'),
        lower(E'\flastchance\f'),
        lower(E'\u00A0lastchance'),
        lower(E'lastchance\u00A0'),
        lower(E'\u00A0lastchance\u00A0'),
        lower(E'\tlastchance\n'),
        lower(E'\nlastchance\t'),
        lower(E'  lastchance'),
        lower(E'lastchance  '),
        lower(E'\t\tlastchance'),
        lower(E'lastchance\t\t'),
        lower(E'lastchance.'),
        lower(E'lastchance!'),
        lower(E'lastchance,'),
        lower(E'lastchance:'),
        lower(E'lastchance;'),
        lower(E'lastchance!!'),
        lower(E' lastchance.'),
        lower(E'(lastchance)'),
        lower(E'[lastchance]'),
        lower(E'local announcement'),
        lower(E'local  announcement'),
        lower(E'local\tannouncement'),
        lower(E'local\t\tannouncement'),
        lower(E'local-announcement'),
        lower(E'local--announcement'),
        lower(E'local_announcement'),
        lower(E'local__announcement'),
        lower(E'local - announcement'),
        lower(E'local -announcement'),
        lower(E'local- announcement'),
        lower(E'local.announcement'),
        lower(E'local..announcement'),
        lower(E'local/announcement'),
        lower(E'local//announcement'),
        lower(E'local|announcement'),
        lower(E'local||announcement'),
        lower(E'local:announcement'),
        lower(E'local::announcement'),
        lower(E'local;announcement'),
        lower(E'local;;announcement'),
        lower(E'local\\announcement'),
        lower(E'local\u000Bannouncement'),
        lower(E'local\fannouncement'),
        lower(E'local\rannouncement'),
        lower(E'localannouncement'),
        lower(E'local\u00A0announcement'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\u3000\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\u3000\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C \uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C \uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF0D\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\uFF0D\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C-\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C-\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF3F\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\uFF3F\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C_\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C_\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E'\uFF4C\uFF4F\uFF43\uFF41\uFF4C\uFF41\uFF4E\uFF4E\uFF4F\uFF55\uFF4E\uFF43\uFF45\uFF4D\uFF45\uFF4E\uFF54'),
        lower(E'\uFF2C\uFF2F\uFF23\uFF21\uFF2C\uFF21\uFF2E\uFF2E\uFF2F\uFF35\uFF2E\uFF23\uFF25\uFF2D\uFF25\uFF2E\uFF34'),
        lower(E' local announcement'),
        lower(E'local announcement '),
        lower(E' local announcement '),
        lower(E'\tlocal announcement'),
        lower(E'local announcement\t'),
        lower(E'\tlocal announcement\t'),
        lower(E'\nlocal announcement'),
        lower(E'local announcement\n'),
        lower(E'\nlocal announcement\n'),
        lower(E'\rlocal announcement'),
        lower(E'local announcement\r'),
        lower(E'\rlocal announcement\r'),
        lower(E'\u000Blocal announcement'),
        lower(E'local announcement\u000B'),
        lower(E'\u000Blocal announcement\u000B'),
        lower(E'\flocal announcement'),
        lower(E'local announcement\f'),
        lower(E'\flocal announcement\f'),
        lower(E'\u00A0local announcement'),
        lower(E'local announcement\u00A0'),
        lower(E'\u00A0local announcement\u00A0'),
        lower(E'\tlocal announcement\n'),
        lower(E'\nlocal announcement\t'),
        lower(E'  local announcement'),
        lower(E'local announcement  '),
        lower(E'\t\tlocal announcement'),
        lower(E'local announcement\t\t'),
        lower(E'local announcement.'),
        lower(E'local announcement!'),
        lower(E'local announcement,'),
        lower(E'local announcement:'),
        lower(E'local announcement;'),
        lower(E'local announcement!!'),
        lower(E' local announcement.'),
        lower(E'(local announcement)'),
        lower(E'[local announcement]'),
        lower(E' local-announcement'),
        lower(E'local-announcement '),
        lower(E' local-announcement '),
        lower(E'\tlocal-announcement'),
        lower(E'local-announcement\t'),
        lower(E'\tlocal-announcement\t'),
        lower(E'\nlocal-announcement'),
        lower(E'local-announcement\n'),
        lower(E'\nlocal-announcement\n'),
        lower(E'\rlocal-announcement'),
        lower(E'local-announcement\r'),
        lower(E'\rlocal-announcement\r'),
        lower(E'\u000Blocal-announcement'),
        lower(E'local-announcement\u000B'),
        lower(E'\u000Blocal-announcement\u000B'),
        lower(E'\flocal-announcement'),
        lower(E'local-announcement\f'),
        lower(E'\flocal-announcement\f'),
        lower(E'\u00A0local-announcement'),
        lower(E'local-announcement\u00A0'),
        lower(E'\u00A0local-announcement\u00A0'),
        lower(E'\tlocal-announcement\n'),
        lower(E'\nlocal-announcement\t'),
        lower(E'  local-announcement'),
        lower(E'local-announcement  '),
        lower(E'\t\tlocal-announcement'),
        lower(E'local-announcement\t\t'),
        lower(E'local-announcement.'),
        lower(E'local-announcement!'),
        lower(E'local-announcement,'),
        lower(E'local-announcement:'),
        lower(E'local-announcement;'),
        lower(E'local-announcement!!'),
        lower(E' local-announcement.'),
        lower(E'(local-announcement)'),
        lower(E'[local-announcement]'),
        lower(E' local_announcement'),
        lower(E'local_announcement '),
        lower(E' local_announcement '),
        lower(E'\tlocal_announcement'),
        lower(E'local_announcement\t'),
        lower(E'\tlocal_announcement\t'),
        lower(E'\nlocal_announcement'),
        lower(E'local_announcement\n'),
        lower(E'\nlocal_announcement\n'),
        lower(E'\rlocal_announcement'),
        lower(E'local_announcement\r'),
        lower(E'\rlocal_announcement\r'),
        lower(E'\u000Blocal_announcement'),
        lower(E'local_announcement\u000B'),
        lower(E'\u000Blocal_announcement\u000B'),
        lower(E'\flocal_announcement'),
        lower(E'local_announcement\f'),
        lower(E'\flocal_announcement\f'),
        lower(E'\u00A0local_announcement'),
        lower(E'local_announcement\u00A0'),
        lower(E'\u00A0local_announcement\u00A0'),
        lower(E'\tlocal_announcement\n'),
        lower(E'\nlocal_announcement\t'),
        lower(E'  local_announcement'),
        lower(E'local_announcement  '),
        lower(E'\t\tlocal_announcement'),
        lower(E'local_announcement\t\t'),
        lower(E'local_announcement.'),
        lower(E'local_announcement!'),
        lower(E'local_announcement,'),
        lower(E'local_announcement:'),
        lower(E'local_announcement;'),
        lower(E'local_announcement!!'),
        lower(E' local_announcement.'),
        lower(E'(local_announcement)'),
        lower(E'[local_announcement]'),
        lower(E' localannouncement'),
        lower(E'localannouncement '),
        lower(E' localannouncement '),
        lower(E'\tlocalannouncement'),
        lower(E'localannouncement\t'),
        lower(E'\tlocalannouncement\t'),
        lower(E'\nlocalannouncement'),
        lower(E'localannouncement\n'),
        lower(E'\nlocalannouncement\n'),
        lower(E'\rlocalannouncement'),
        lower(E'localannouncement\r'),
        lower(E'\rlocalannouncement\r'),
        lower(E'\u000Blocalannouncement'),
        lower(E'localannouncement\u000B'),
        lower(E'\u000Blocalannouncement\u000B'),
        lower(E'\flocalannouncement'),
        lower(E'localannouncement\f'),
        lower(E'\flocalannouncement\f'),
        lower(E'\u00A0localannouncement'),
        lower(E'localannouncement\u00A0'),
        lower(E'\u00A0localannouncement\u00A0'),
        lower(E'\tlocalannouncement\n'),
        lower(E'\nlocalannouncement\t'),
        lower(E'  localannouncement'),
        lower(E'localannouncement  '),
        lower(E'\t\tlocalannouncement'),
        lower(E'localannouncement\t\t'),
        lower(E'localannouncement.'),
        lower(E'localannouncement!'),
        lower(E'localannouncement,'),
        lower(E'localannouncement:'),
        lower(E'localannouncement;'),
        lower(E'localannouncement!!'),
        lower(E' localannouncement.'),
        lower(E'(localannouncement)'),
        lower(E'[localannouncement]'),
        lower(E'cancer awareness walk'),
        lower(E'cancer  awareness  walk'),
        lower(E'cancer\tawareness\twalk'),
        lower(E'cancer\t\tawareness\t\twalk'),
        lower(E'cancer-awareness-walk'),
        lower(E'cancer--awareness--walk'),
        lower(E'cancer_awareness_walk'),
        lower(E'cancer__awareness__walk'),
        lower(E'cancer - awareness - walk'),
        lower(E'cancer -awareness -walk'),
        lower(E'cancer- awareness- walk'),
        lower(E'cancer.awareness.walk'),
        lower(E'cancer..awareness..walk'),
        lower(E'cancer/awareness/walk'),
        lower(E'cancer//awareness//walk'),
        lower(E'cancer|awareness|walk'),
        lower(E'cancer||awareness||walk'),
        lower(E'cancer:awareness:walk'),
        lower(E'cancer::awareness::walk'),
        lower(E'cancer;awareness;walk'),
        lower(E'cancer;;awareness;;walk'),
        lower(E'cancer\\awareness\\walk'),
        lower(E'cancer\u000Bawareness\u000Bwalk'),
        lower(E'cancer\fawareness\fwalk'),
        lower(E'cancer\rawareness\rwalk'),
        lower(E'cancerawarenesswalk'),
        lower(E'cancer\u00A0awareness\u00A0walk'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\u3000\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\u3000\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\u3000\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\u3000\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52 \uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53 \uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32 \uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33 \uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\uFF0D\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\uFF0D\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\uFF0D\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\uFF0D\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52-\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53-\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32-\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33-\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\uFF3F\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\uFF3F\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\uFF3F\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\uFF3F\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52_\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53_\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32_\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33_\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E'\uFF43\uFF41\uFF4E\uFF43\uFF45\uFF52\uFF41\uFF57\uFF41\uFF52\uFF45\uFF4E\uFF45\uFF53\uFF53\uFF57\uFF41\uFF4C\uFF4B'),
        lower(E'\uFF23\uFF21\uFF2E\uFF23\uFF25\uFF32\uFF21\uFF37\uFF21\uFF32\uFF25\uFF2E\uFF25\uFF33\uFF33\uFF37\uFF21\uFF2C\uFF2B'),
        lower(E' cancer awareness walk'),
        lower(E'cancer awareness walk '),
        lower(E' cancer awareness walk '),
        lower(E'\tcancer awareness walk'),
        lower(E'cancer awareness walk\t'),
        lower(E'\tcancer awareness walk\t'),
        lower(E'\ncancer awareness walk'),
        lower(E'cancer awareness walk\n'),
        lower(E'\ncancer awareness walk\n'),
        lower(E'\rcancer awareness walk'),
        lower(E'cancer awareness walk\r'),
        lower(E'\rcancer awareness walk\r'),
        lower(E'\u000Bcancer awareness walk'),
        lower(E'cancer awareness walk\u000B'),
        lower(E'\u000Bcancer awareness walk\u000B'),
        lower(E'\fcancer awareness walk'),
        lower(E'cancer awareness walk\f'),
        lower(E'\fcancer awareness walk\f'),
        lower(E'\u00A0cancer awareness walk'),
        lower(E'cancer awareness walk\u00A0'),
        lower(E'\u00A0cancer awareness walk\u00A0'),
        lower(E'\tcancer awareness walk\n'),
        lower(E'\ncancer awareness walk\t'),
        lower(E'  cancer awareness walk'),
        lower(E'cancer awareness walk  '),
        lower(E'\t\tcancer awareness walk'),
        lower(E'cancer awareness walk\t\t'),
        lower(E'cancer awareness walk.'),
        lower(E'cancer awareness walk!'),
        lower(E'cancer awareness walk,'),
        lower(E'cancer awareness walk:'),
        lower(E'cancer awareness walk;'),
        lower(E'cancer awareness walk!!'),
        lower(E' cancer awareness walk.'),
        lower(E'(cancer awareness walk)'),
        lower(E'[cancer awareness walk]'),
        lower(E' cancer-awareness-walk'),
        lower(E'cancer-awareness-walk '),
        lower(E' cancer-awareness-walk '),
        lower(E'\tcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\t'),
        lower(E'\tcancer-awareness-walk\t'),
        lower(E'\ncancer-awareness-walk'),
        lower(E'cancer-awareness-walk\n'),
        lower(E'\ncancer-awareness-walk\n'),
        lower(E'\rcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\r'),
        lower(E'\rcancer-awareness-walk\r'),
        lower(E'\u000Bcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\u000B'),
        lower(E'\u000Bcancer-awareness-walk\u000B'),
        lower(E'\fcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\f'),
        lower(E'\fcancer-awareness-walk\f'),
        lower(E'\u00A0cancer-awareness-walk'),
        lower(E'cancer-awareness-walk\u00A0'),
        lower(E'\u00A0cancer-awareness-walk\u00A0'),
        lower(E'\tcancer-awareness-walk\n'),
        lower(E'\ncancer-awareness-walk\t'),
        lower(E'  cancer-awareness-walk'),
        lower(E'cancer-awareness-walk  '),
        lower(E'\t\tcancer-awareness-walk'),
        lower(E'cancer-awareness-walk\t\t'),
        lower(E'cancer-awareness-walk.'),
        lower(E'cancer-awareness-walk!'),
        lower(E'cancer-awareness-walk,'),
        lower(E'cancer-awareness-walk:'),
        lower(E'cancer-awareness-walk;'),
        lower(E'cancer-awareness-walk!!'),
        lower(E' cancer-awareness-walk.'),
        lower(E'(cancer-awareness-walk)'),
        lower(E'[cancer-awareness-walk]'),
        lower(E' cancer_awareness_walk'),
        lower(E'cancer_awareness_walk '),
        lower(E' cancer_awareness_walk '),
        lower(E'\tcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\t'),
        lower(E'\tcancer_awareness_walk\t'),
        lower(E'\ncancer_awareness_walk'),
        lower(E'cancer_awareness_walk\n'),
        lower(E'\ncancer_awareness_walk\n'),
        lower(E'\rcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\r'),
        lower(E'\rcancer_awareness_walk\r'),
        lower(E'\u000Bcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\u000B'),
        lower(E'\u000Bcancer_awareness_walk\u000B'),
        lower(E'\fcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\f'),
        lower(E'\fcancer_awareness_walk\f'),
        lower(E'\u00A0cancer_awareness_walk'),
        lower(E'cancer_awareness_walk\u00A0'),
        lower(E'\u00A0cancer_awareness_walk\u00A0'),
        lower(E'\tcancer_awareness_walk\n'),
        lower(E'\ncancer_awareness_walk\t'),
        lower(E'  cancer_awareness_walk'),
        lower(E'cancer_awareness_walk  '),
        lower(E'\t\tcancer_awareness_walk'),
        lower(E'cancer_awareness_walk\t\t'),
        lower(E'cancer_awareness_walk.'),
        lower(E'cancer_awareness_walk!'),
        lower(E'cancer_awareness_walk,'),
        lower(E'cancer_awareness_walk:'),
        lower(E'cancer_awareness_walk;'),
        lower(E'cancer_awareness_walk!!'),
        lower(E' cancer_awareness_walk.'),
        lower(E'(cancer_awareness_walk)'),
        lower(E'[cancer_awareness_walk]'),
        lower(E' cancerawarenesswalk'),
        lower(E'cancerawarenesswalk '),
        lower(E' cancerawarenesswalk '),
        lower(E'\tcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\t'),
        lower(E'\tcancerawarenesswalk\t'),
        lower(E'\ncancerawarenesswalk'),
        lower(E'cancerawarenesswalk\n'),
        lower(E'\ncancerawarenesswalk\n'),
        lower(E'\rcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\r'),
        lower(E'\rcancerawarenesswalk\r'),
        lower(E'\u000Bcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\u000B'),
        lower(E'\u000Bcancerawarenesswalk\u000B'),
        lower(E'\fcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\f'),
        lower(E'\fcancerawarenesswalk\f'),
        lower(E'\u00A0cancerawarenesswalk'),
        lower(E'cancerawarenesswalk\u00A0'),
        lower(E'\u00A0cancerawarenesswalk\u00A0'),
        lower(E'\tcancerawarenesswalk\n'),
        lower(E'\ncancerawarenesswalk\t'),
        lower(E'  cancerawarenesswalk'),
        lower(E'cancerawarenesswalk  '),
        lower(E'\t\tcancerawarenesswalk'),
        lower(E'cancerawarenesswalk\t\t'),
        lower(E'cancerawarenesswalk.'),
        lower(E'cancerawarenesswalk!'),
        lower(E'cancerawarenesswalk,'),
        lower(E'cancerawarenesswalk:'),
        lower(E'cancerawarenesswalk;'),
        lower(E'cancerawarenesswalk!!'),
        lower(E' cancerawarenesswalk.'),
        lower(E'(cancerawarenesswalk)'),
        lower(E'[cancerawarenesswalk]')
      );
RESET statement_timeout;
