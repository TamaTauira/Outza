import { createHash, randomBytes } from 'node:crypto'
import { prisma } from '@/lib/prisma'

/**
 * Single-use upload tokens for guest listers (RT-C26).
 *
 * POST /api/local/image used to take uploads from anyone on the internet:
 * every call minted a permanent public object, at up to 8 MB of sharp
 * decode a time, with no account and no record. Signed-in listers now
 * upload with their session, but the guest listing flows are guest-first
 * by design — the photo is picked before any account exists, and the
 * listing itself is only created at submit. So the listing-creation
 * routes (POST /api/local, lib/community's submitCommunity) mint one of
 * these tokens when a GUEST creates a listing, and return it with the
 * creation response; the browser then uploads the held photo against
 * (token, listingId), and the image route attaches the stored object
 * straight to that listing. An upload now always costs either a session
 * or a created listing — and listing creation already carries its own
 * validation, honeypot and per-IP/email caps, with every guest listing
 * landing in the human review queue.
 *
 * The token is 32 random bytes, stored only as its SHA-256 hash (the
 * CommunityCode pattern), bound to one listing of one kind, good for two
 * hours — long enough to finish a listing in one sitting, including the
 * emailed-code pause in the community flow — and spent by a single
 * atomic UPDATE ... WHERE usedAt IS NULL, so a replayed or raced token
 * cannot attach a second object. Storage is a small aux table
 * (lib/upload-rate-limit, lib/job-watermark pattern), provisioned by
 * prisma/sql/20261231_ensure_aux_tables.sql and only probed here
 * since the F-13 stage-2 retirement. Minting fails soft
 * (null, logged): a listing must never fail because its photo token
 * could not be minted — the photo is optional. Peeking and consuming
 * fail CLOSED: a token that cannot be verified is not honoured.
 */

export const GUEST_UPLOAD_TOKEN_TTL_MS = 2 * 60 * 60 * 1000
export type GuestUploadKind = 'local' | 'community'

export function hashGuestUploadToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

let tableReady: Promise<void> | null = null

/**
 * Probe-only (F-13 stage-2 retirement, 31 Dec 2026): the table
 * exists in production, so this only verifies it is there; the
 * runtime database role must not need DDL rights. A missing table
 * throws loudly here, and the callers' existing fail-soft /
 * fail-closed handling decides what that means per door.
 */
function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      try {
        await prisma.$queryRaw`SELECT 1 FROM "GuestImageUploadToken" LIMIT 1`
      } catch (err) {
        throw new Error(
          '[guest-upload-token] required table "GuestImageUploadToken" is missing or unreadable. ' +
          'Provision it as the database owner (prisma/sql/20261231_ensure_aux_tables.sql, ' +
          'after a snapshot); the app no longer creates tables at runtime. ' +
          `Probe error: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    })().catch((err) => {
      tableReady = null
      throw err
    })
  }
  return tableReady
}

/** Mint a token for a just-created guest listing. Returns the plaintext
 *  token for the creation response, or null when minting failed (logged;
 *  the listing stands either way, its photo simply stays unuploaded). */
export async function mintGuestUploadToken(kind: GuestUploadKind, listingId: string): Promise<string | null> {
  try {
    await ensureTable()
    const token = randomBytes(32).toString('hex')
    const now = new Date()
    await prisma.$executeRaw`
      INSERT INTO "GuestImageUploadToken" ("tokenHash", "kind", "listingId", "expiresAt", "createdAt")
      VALUES (${hashGuestUploadToken(token)}, ${kind}, ${listingId}, ${new Date(now.getTime() + GUEST_UPLOAD_TOKEN_TTL_MS)}, ${now})
    `
    return token
  } catch (err) {
    console.error('[guest-upload-token] mint failed', err instanceof Error ? err.message : err)
    return null
  }
}

/** Read-only validity check: which kind of listing this token serves, or
 *  null when the token is unknown, spent, expired, or bound to another
 *  listing. The image route peeks before the sharp decode and consumes
 *  only once the image is known good, so a bad file never burns a token. */
export async function peekGuestUploadToken(token: string, listingId: string): Promise<{ kind: GuestUploadKind } | null> {
  try {
    await ensureTable()
    const rows = await prisma.$queryRaw<{ kind: string }[]>`
      SELECT "kind" FROM "GuestImageUploadToken"
      WHERE "tokenHash" = ${hashGuestUploadToken(token)} AND "listingId" = ${listingId}
        AND "usedAt" IS NULL AND "expiresAt" > ${new Date()}
    `
    const kind = rows[0]?.kind
    return kind === 'local' || kind === 'community' ? { kind } : null
  } catch (err) {
    console.error('[guest-upload-token] peek failed', err instanceof Error ? err.message : err)
    return null
  }
}

/** Spend the token atomically. True only for the one call that flips
 *  usedAt on a live, unspent token for this listing. */
export async function consumeGuestUploadToken(token: string, listingId: string): Promise<boolean> {
  try {
    await ensureTable()
    const now = new Date()
    const flipped = await prisma.$executeRaw`
      UPDATE "GuestImageUploadToken" SET "usedAt" = ${now}
      WHERE "tokenHash" = ${hashGuestUploadToken(token)} AND "listingId" = ${listingId}
        AND "usedAt" IS NULL AND "expiresAt" > ${now}
    `
    return flipped === 1
  } catch (err) {
    console.error('[guest-upload-token] consume failed', err instanceof Error ? err.message : err)
    return false
  }
}
