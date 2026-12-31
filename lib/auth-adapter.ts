import 'server-only'
import { AsyncLocalStorage } from 'node:async_hooks'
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

/**
 * Atomic connect-link guard. The signIn callback validates the
 * session's sessionVersion, but core calls linkAccount afterwards —
 * a password change/reset landing between the two bumps
 * sessionVersion and severs provider links, and an unguarded link
 * would then re-attach the identity to the reclaimed account. The
 * callback arms this guard (the account and the sessionVersion it
 * validated) in an AsyncLocalStorage store that wraps the Auth.js
 * handlers for the whole request; linkAccount then refuses unless
 * the guarded write the caller supplies lands the link inside the
 * same transaction that re-checks sessionVersion under the user
 * row's lock. No store, no guard: ordinary first sign-in creation
 * is untouched.
 */
export type GoogleLinkGuard = {
  userId: string
  sessionVersion: number
  /** The provider identity the callback arbitrated. The guard
   *  authorises exactly that identity's link onto exactly that
   *  account — a linkAccount call naming any other provider
   *  identity is not the link that was validated and refuses. */
  provider: string
  providerAccountId: string
}

const linkGuardStore = new AsyncLocalStorage<{ guard: GoogleLinkGuard | null; consumed: boolean }>()

export function runWithGoogleLinkGuardStore<T>(fn: () => Promise<T>): Promise<T> {
  return linkGuardStore.run({ guard: null, consumed: false }, fn)
}

/** Arm the guard for this request, once. Returns false outside the
 *  handler store (the caller then cannot rely on the atomic check
 *  and must refuse the link itself) and false on any second arm in
 *  the same request: re-arming after a refusal or a landed write
 *  would reset the once-only spend and let a second write ride a
 *  fresh arbitration nobody validated. The callback arbitrates
 *  exactly one link per request; a second arm is a refusal. */
export function armGoogleLinkGuard(guard: GoogleLinkGuard): boolean {
  const store = linkGuardStore.getStore()
  if (!store || store.guard) return false
  store.guard = guard
  store.consumed = false
  return true
}

/**
 * Spend the armed guard on one account write, or throw. The guard
 * is once-only: it is consumed by the first write that presents
 * itself under it (landed or refused), so no second write in the
 * same request can ride the same arbitration — a later
 * create/update/unlink under a spent guard refuses rather than
 * falling back to the unguarded base adapter. Returns the guard
 * when the write is the exact identity link the callback
 * validated, null when no guard is armed (ordinary sign-in).
 */
function consumeGoogleLinkGuard(account: AccountLike): GoogleLinkGuard | null {
  const store = linkGuardStore.getStore()
  if (!store?.guard) return null
  const guard = store.guard
  if (store.consumed) {
    throw new Error('[auth] google link refused: session no longer live')
  }
  store.consumed = true
  if (
    account.userId !== guard.userId ||
    account.provider !== guard.provider ||
    account.providerAccountId !== guard.providerAccountId
  ) {
    throw new Error('[auth] google link refused: session no longer live')
  }
  return guard
}

export function currentGoogleLinkGuard(): GoogleLinkGuard | null {
  return linkGuardStore.getStore()?.guard ?? null
}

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
export function withAccountTokensStripped(
  adapter: Adapter,
  guardedLinkAccount?: (account: AdapterAccount, guard: GoogleLinkGuard) => Promise<unknown>,
): Adapter {
  const wrapped: Adapter = { ...adapter }

  // One guarded-write path for every account-creation spelling:
  // linkAccount today, createAccount if a future adapter version
  // routes creation through it instead. Under an armed guard the
  // write lands only through the caller's atomic
  // sessionVersion-checked writer, only for the exact provider
  // identity the callback arbitrated, and only once
  // (consumeGoogleLinkGuard) — a future adapter must not become a
  // way around the sever check by renaming the door.
  const guardedCreate = async (
    account: AdapterAccount,
  ): Promise<{ result: unknown } | null> => {
    const guard = consumeGoogleLinkGuard(account as unknown as AccountLike)
    if (!guard) return null
    if (!guardedLinkAccount) {
      throw new Error('[auth] google link refused: session no longer live')
    }
    return { result: stripIfAccount(await guardedLinkAccount(stripAccountTokens(account), guard)) }
  }

  if (adapter.linkAccount) {
    const linkAccount = adapter.linkAccount.bind(adapter)
    wrapped.linkAccount = async (account: AdapterAccount) => {
      const guarded = await guardedCreate(account)
      if (guarded !== null) return guarded.result as Awaited<ReturnType<typeof linkAccount>>
      const result = await linkAccount(stripAccountTokens(account))
      return stripIfAccount(result) as typeof result
    }
  }

  const base = adapter as unknown as AccountLike
  const target = wrapped as unknown as AccountLike
  const createAccount = base['createAccount']
  if (typeof createAccount === 'function') {
    target['createAccount'] = async (account: AccountLike) => {
      const guarded = await guardedCreate(account as unknown as AdapterAccount)
      if (guarded !== null) return guarded.result
      return stripIfAccount(
        await (createAccount as (a: AccountLike) => Promise<unknown>).call(adapter, stripAccountTokens(account)),
      )
    }
  }
  // updateAccount / unlinkAccount under an armed guard refuse
  // outright: an update can reassign a provider identity to
  // another account, and neither write can be proven inside the
  // guard's atomic sessionVersion transaction. The callback
  // arbitrated one identity's creation, nothing else; a future
  // adapter calling these mid-connect fails closed instead of
  // mutating links the arbitration never saw. Unguarded, they
  // pass through token-stripped as before.
  for (const name of ['updateAccount', 'unlinkAccount'] as const) {
    const fn = base[name]
    if (typeof fn === 'function') {
      target[name] = async (account: AccountLike) => {
        if (linkGuardStore.getStore()?.guard) {
          throw new Error('[auth] google link refused: session no longer live')
        }
        return stripIfAccount(await (fn as (a: AccountLike) => Promise<unknown>).call(adapter, stripAccountTokens(account)))
      }
    }
  }
  const getAccount = base['getAccount']
  if (typeof getAccount === 'function') {
    target['getAccount'] = async (...args: unknown[]) =>
      stripIfAccount(await (getAccount as (...a: unknown[]) => Promise<unknown>).apply(adapter, args))
  }
  // Future account-mutating methods: any other function the base
  // adapter exposes whose name spells an account write (a future
  // deleteAccount, upsertAccount, ...) refuses under an armed or
  // spent guard instead of passing through unguarded — the guard
  // arbitrated one identity's creation, and a renamed door must
  // not become a way around the sever check. Reads (get*) and
  // non-account methods pass through untouched, guarded or not:
  // core legitimately reads through the adapter mid-connect.
  const handled = new Set(['linkAccount', 'createAccount', 'updateAccount', 'unlinkAccount', 'getAccount'])
  for (const name of Object.keys(base)) {
    if (handled.has(name)) continue
    const fn = base[name]
    if (typeof fn !== 'function') continue
    const accountWrite = name === 'deleteUser' || (/account/i.test(name) && !/^get/i.test(name))
    if (!accountWrite) continue
    target[name] = async (...args: unknown[]) => {
      if (linkGuardStore.getStore()?.guard) {
        throw new Error('[auth] google link refused: session no longer live')
      }
      return stripIfAccount(await (fn as (...a: unknown[]) => Promise<unknown>).apply(adapter, args))
    }
  }

  return wrapped
}
