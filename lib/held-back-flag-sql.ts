/**
 * Generates the materialised-flag SQL (saturation fix-forward,
 * 1 Jan 2027): heldBackByTitle on Event + LocalListing, and
 * statusSqlHidden on Event only (LocalListing.status is an
 * approval state -- PENDING/APPROVED/REJECTED/REMOVED -- and no
 * consumer applies the cancelled judgement to it; verified by
 * census of NOT_CANCELLED_STATUS_WHERE consumers, all Event).
 *
 * Why: every public statement carried NOT (OR of 499 title ILIKE
 * arms) plus the cancelled-status letter conjunction (131 ILIKE
 * arms + a 2,405-spelling rescue IN list). Negated substring arms
 * cannot use the pg_trgm GIN index on Event(title), so
 * per-statement CPU had a floor no index could remove. The flags
 * evaluate the identical predicates once per title/status write.
 *
 * Equivalence is by construction: each title arm compiles to the
 * same ILIKE pattern Prisma compiled for it (contains -> '%v%',
 * startsWith -> 'v%', endsWith -> '%v', escapeLikePattern already
 * applied to v in the arm list, default backslash escape), and
 * insensitive equals compiles to lower(title) = lower(v). The
 * status flag is (c-variant AND a-variant AND n-variant AND
 * l-variant present) AND NOT (lower(status) IN rescue list) --
 * exactly the complement of the old NOT_CANCELLED_STATUS_WHERE
 * arm shape (kept exported as NOT_CANCELLED_STATUS_WHERE_ARMS).
 * title and status are NOT NULL, so neither expression is null.
 * JS shaping (titleHeldBack, isCancelledStatus, isStatusSqlHidden)
 * is unchanged and still runs on shaped surfaces; the flags
 * replace only the SQL pre-filters, with identical semantics.
 * Assumed, as before: Prisma passes contains/startsWith values
 * as unescaped LIKE patterns and compiles insensitive equals/IN
 * via lower(); real-Postgres execution is NOT TESTED in CI -- the
 * mismatch counts in the generated SQL's verify block are the
 * compensating control and gate the merge.
 *
 * Literal safety (RED H3 / BLUE M2): EVERY string literal in the
 * generated SQL is an E'...' escape literal, pure ASCII. Encoding,
 * pinned: backslash doubled; single quote doubled; tab/CR/LF/FF
 * as \t \r \n \f; VT as \u000B (Postgres E-strings have NO \v
 * escape -- E'\v' is the letter v, which would silently change
 * the arm); every other non-ASCII or control character as
 * \uXXXX (BMP) or \UXXXXXXXX (astral), so NBSP, ZWSP, fullwidth
 * and accented variants survive any console paste byte-for-byte
 * and standard_conforming_strings is irrelevant.
 *
 * Arm-shape strictness (RED M3): the compiler throws on any arm
 * it does not fully understand -- a mode other than
 * 'insensitive', more/fewer than one operator, or any extra key
 * beside the operator and mode -- instead of silently compiling
 * a different predicate than the arm list states.
 *
 * The triggers fire BEFORE INSERT OR UPDATE OF the judged column
 * and the flag column, so every write path is covered -- Prisma
 * create/update/upsert/updateMany, nested writes, raw SQL,
 * scripts, manual console edits -- and a stray application write
 * of a flag is recomputed from title/status, never trusted.
 * Counter/image-only updates do not fire them.
 */
import { HELD_BACK_TITLE_ARMS } from './community-shared'
import {
  CANCELLED_SQL_LETTER_VARIANTS,
  CANCELLED_SQL_REQUIRED_LETTERS,
  NEGATED_CANCELLED_SPELLINGS,
  NON_CANCELLED_ALLOWLIST_SPELLINGS,
  escapeLikePattern,
} from './status-judgement'

type TitleArm = { title: Record<string, string> }

/** Pinned E'...' literal encoding -- see header. Pure ASCII out. */
export function sqlLiteral(value: string): string {
  let out = "E'"
  for (const ch of value) {
    const cp = ch.codePointAt(0) as number
    if (ch === '\\') out += '\\\\'
    else if (ch === "'") out += "''"
    else if (ch === '\t') out += '\\t'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\f') out += '\\f'
    else if (cp >= 0x20 && cp <= 0x7e) out += ch
    else if (cp <= 0xffff) out += `\\u${cp.toString(16).toUpperCase().padStart(4, '0')}`
    else out += `\\U${cp.toString(16).toUpperCase().padStart(8, '0')}`
  }
  return `${out}'`
}

export function heldBackArmSql(arm: TitleArm, column = 'NEW."title"'): string {
  const t = arm.title
  const keys = Object.keys(t)
  const operators = keys.filter((k) => k !== 'mode')
  if (operators.length !== 1 || keys.some((k) => k !== 'mode' && !['contains', 'startsWith', 'endsWith', 'equals'].includes(k))) {
    throw new Error(`unknown held-back arm shape: ${JSON.stringify(arm)}`)
  }
  if ('mode' in t && t.mode !== 'insensitive') {
    throw new Error(`held-back arm mode must be insensitive: ${JSON.stringify(arm)}`)
  }
  const [operator] = operators
  const v = t[operator]
  if (typeof v !== 'string') throw new Error(`held-back arm value must be a string: ${JSON.stringify(arm)}`)
  if (operator === 'contains') return `${column} ILIKE ${sqlLiteral(`%${v}%`)}`
  if (operator === 'startsWith') return `${column} ILIKE ${sqlLiteral(`${v}%`)}`
  if (operator === 'endsWith') return `${column} ILIKE ${sqlLiteral(`%${v}`)}`
  return `lower(${column}) = lower(${sqlLiteral(v)})`
}

/** Positive held-back predicate over a title column expression. */
export function heldBackPredicateSql(column: string): string {
  const arms = HELD_BACK_TITLE_ARMS as unknown as TitleArm[]
  return arms.map((arm) => heldBackArmSql(arm, column)).join(' OR\n      ')
}

/**
 * Positive SQL-hidden status predicate over a status column
 * expression: every required letter present in some variant
 * form, and the status is not an exact rescue spelling. This is
 * the complement of NOT_CANCELLED_STATUS_WHERE_ARMS.
 */
export function statusSqlHiddenPredicateSql(column: string): string {
  const letters = CANCELLED_SQL_REQUIRED_LETTERS.map((letter) => {
    const variants = CANCELLED_SQL_LETTER_VARIANTS[letter]
      .map((variant) => `${column} ILIKE ${sqlLiteral(`%${escapeLikePattern(variant)}%`)}`)
      .join(' OR\n        ')
    return `      (${variants})`
  }).join(' AND\n')
  const rescue = [...NEGATED_CANCELLED_SPELLINGS, ...NON_CANCELLED_ALLOWLIST_SPELLINGS]
    .map((spelling) => `lower(${sqlLiteral(spelling)})`)
    .join(',\n        ')
  return `(\n${letters}\n    ) AND lower(${column}) NOT IN (\n        ${rescue}\n      )`
}

function backfillProcedure(name: string, table: string, flagColumns: string[]): string {
  const setList = flagColumns.map((c) => `"${c}" = "${c}"`).join(', ')
  return `CREATE OR REPLACE PROCEDURE ${name}(start_cursor text DEFAULT '')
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
      SELECT "id" FROM "${table}" WHERE "id" > last_id ORDER BY "id" LIMIT 2000
    ) batch;
    EXIT WHEN batch_ids IS NULL;
    UPDATE "${table}" SET ${setList} WHERE "id" = ANY(batch_ids);
    last_id := batch_ids[array_upper(batch_ids, 1)];
    batch_no := batch_no + 1;
    RAISE NOTICE '${table} flag backfill batch % committed next, last cursor id %', batch_no, last_id;
    COMMIT;
  END LOOP;
  PERFORM set_config('statement_timeout', prev_statement_timeout, false);
  PERFORM set_config('lock_timeout', prev_lock_timeout, false);
  RAISE NOTICE '${table} flag backfill complete, last cursor id %', last_id;
END;
$proc$;`
}

export function heldBackTitleFlagSql(): string {
  const arms = HELD_BACK_TITLE_ARMS as unknown as TitleArm[]
  const letterArmCount = CANCELLED_SQL_REQUIRED_LETTERS
    .reduce((n, letter) => n + CANCELLED_SQL_LETTER_VARIANTS[letter].length, 0)
  const rescueCount = NEGATED_CANCELLED_SPELLINGS.length + NON_CANCELLED_ALLOWLIST_SPELLINGS.length
  return `-- Materialised judgement flags (saturation fault, 1 Jan 2027):
--   "Event"."heldBackByTitle"       -- the ${arms.length}-arm held-back title
--                                     predicate (497 ILIKE + 2 equals)
--   "LocalListing"."heldBackByTitle" -- same predicate, local listings
--   "Event"."statusSqlHidden"       -- the cancelled-status SQL judgement
--                                     (${letterArmCount} letter-variant ILIKE arms
--                                     + ${rescueCount} rescue spellings)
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
-- ASCII (backslash doubled; tab/CR/LF/FF as \\t \\r \\n \\f; VT as
-- \\u000B -- Postgres has no \\v escape; all other non-ASCII as
-- \\uXXXX), so a console paste cannot mangle an arm and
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
      ${heldBackPredicateSql('NEW."title"')}
  );
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

CREATE OR REPLACE FUNCTION status_sql_hidden_flag() RETURNS trigger AS $fn$
BEGIN
  NEW."statusSqlHidden" := ${statusSqlHiddenPredicateSql('NEW."status"')};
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
${backfillProcedure('backfill_event_flags', 'Event', ['heldBackByTitle', 'statusSqlHidden'])}

${backfillProcedure('backfill_local_listing_flags', 'LocalListing', ['heldBackByTitle'])}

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
      ${heldBackPredicateSql('"title"')}
 );
SELECT count(*) AS local_title_mismatches FROM "LocalListing"
 WHERE "heldBackByTitle" <> (
      ${heldBackPredicateSql('"title"')}
 );
SELECT count(*) AS event_status_mismatches FROM "Event"
 WHERE "statusSqlHidden" <> ${statusSqlHiddenPredicateSql('"status"')};
RESET statement_timeout;
`
}
