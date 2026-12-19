import 'server-only'
import type { Adapter, AdapterAccount } from 'next-auth/adapters'

/**
 * F-07 (Phase 2, B-2): the NextAuth `Account` table must not persist
 * OAuth tokens. The full-tree inventory (security-hardening-phase1/
 * job9-inventory.md) proved the persisted `refresh_token`,
 * `access_token` and `id_token` columns are NEVER read back:
 *
 * - the only Account reads in the codebase select `userId`
 *   (auth.ts connect-from-settings arbitration) or `id`
 *   (GET /api/me/google) — never a token field;
 * - the auth callbacks use only the in-memory `account` object core
 *   passes at sign-in time (`provider`, `providerAccountId`) and the
 *   `profile` claims (`email`, `email_verified`) — neither depends on
 *   anything being stored;
 * - no token-refresh exchange exists for NextAuth accounts (the only
 *   one in the tree is the Google Business Profile flow, against a
 *   different table whose refresh token is AES-256-GCM encrypted);
 * - the Google provider requests no offline access, so a
 *   `refresh_token` is normally never issued in the first place.
 *
 * So instead of encrypting values nothing needs, this wrapper stops
 * them being stored at all: every adapter account write has the three
 * token fields forced to null, and any adapter account read has them
 * nulled on the way out, so a legacy plaintext row (written before
 * this change, cleaned up by the gated SQL in
 * prisma/sql/20261219_account_token_cleanup.sql) can never surface a
 * token to core either. Every other adapter method — users, sessions,
 * verification tokens — passes through untouched, and the account's
 * non-token fields (provider, providerAccountId, userId, type,
 * expires_at, token_type, scope, session_state) are preserved exactly,
 * which is everything the connect-from-settings flow arbitrates on.
 */

type AccountLike = Record<string, unknown>

const ACCOUNT_TOKEN_FIELDS = ['refresh_token', 'access_token', 'id_token'] as const

/** A copy of the account with the three persisted OAuth token fields nulled. */
export function stripAccountTokens<T extends object>(account: T): T {
  const copy: AccountLike = { ...(account as AccountLike) }
  for (const field of ACCOUNT_TOKEN_FIELDS) copy[field] = null
  return copy as T
}

function stripIfAccount(value: unknown): unknown {
  return value && typeof value === 'object' ? stripAccountTokens(value as AccountLike) : value
}

/**
 * Wraps an Auth.js adapter so no OAuth token is ever persisted on an
 * Account row. `linkAccount` is the write path the PrismaAdapter uses
 * (both first sign-in creation and the settings connect flow's link go
 * through it); `createAccount` / `updateAccount` are wrapped too if an
 * adapter version ever exposes them, and `getAccount` is stripped on
 * read as defence in depth. Methods the base adapter does not have are
 * never invented.
 */
export function withAccountTokensStripped(adapter: Adapter): Adapter {
  const wrapped: Adapter = { ...adapter }

  if (adapter.linkAccount) {
    const linkAccount = adapter.linkAccount.bind(adapter)
    wrapped.linkAccount = async (account: AdapterAccount) => {
      const result = await linkAccount(stripAccountTokens(account))
      return stripIfAccount(result) as typeof result
    }
  }

  const base = adapter as unknown as AccountLike
  const target = wrapped as unknown as AccountLike
  for (const name of ['createAccount', 'updateAccount'] as const) {
    const fn = base[name]
    if (typeof fn === 'function') {
      target[name] = async (account: AccountLike) =>
        stripIfAccount(await (fn as (a: AccountLike) => Promise<unknown>).call(adapter, stripAccountTokens(account)))
    }
  }
  const getAccount = base['getAccount']
  if (typeof getAccount === 'function') {
    target['getAccount'] = async (...args: unknown[]) =>
      stripIfAccount(await (getAccount as (...a: unknown[]) => Promise<unknown>).apply(adapter, args))
  }

  return wrapped
}
