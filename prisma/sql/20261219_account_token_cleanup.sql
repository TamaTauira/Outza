-- F-07 (Security Hardening Phase 2, Job 9 / B-2): clear the OAuth
-- tokens persisted in plaintext on existing Account rows.
--
-- DO NOT RUN until the coordinator gates it: take a Neon snapshot
-- first, then apply once, with the Job 9 deploy already live (the
-- code fix — lib/auth-adapter.ts wrapping the PrismaAdapter in
-- auth.ts — stops all NEW plaintext persistence from deploy time, so
-- this cleanup only has to deal with rows written before it).
--
-- The full-tree inventory (job9-inventory.md) proved nothing in the
-- app reads refresh_token / access_token / id_token back from the
-- Account table: the only Account reads select userId or id, the auth
-- callbacks use the in-memory account/profile objects, and no
-- token-refresh exchange exists for NextAuth accounts. Nulling the
-- three columns therefore changes no behaviour; provider,
-- providerAccountId, userId and every other column are untouched, so
-- the connect-from-settings flow and disconnect keep working.
--
-- Until this runs, the exposure that remains is exactly the tokens
-- already sitting in the table: access tokens (short-lived, expired
-- in practice) and id_tokens (the lingering residue) from past
-- Google sign-ins, plus any refresh_token a past offline-access flow
-- may have stored (the current Google provider requests none).
-- It does not delete rows and is safe to re-run.

UPDATE "Account"
SET "refresh_token" = NULL,
    "access_token" = NULL,
    "id_token" = NULL
WHERE "refresh_token" IS NOT NULL
   OR "access_token" IS NOT NULL
   OR "id_token" IS NOT NULL;
