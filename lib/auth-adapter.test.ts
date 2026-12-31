import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { Adapter, AdapterAccount } from 'next-auth/adapters'
import { armGoogleLinkGuard, runWithGoogleLinkGuardStore, stripAccountTokens, withAccountTokensStripped } from './auth-adapter'
import { linkIntentOutcome } from './google-link'

// F-07: the persisted Account OAuth tokens are never read back (see
// job9-inventory.md), so the adapter wrapper stops them being stored
// at all. These tests pin the wrapper against a fake base adapter:
// token fields nulled on every account write (and on account reads),
// everything else about the adapter byte-identical in behaviour.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const GOOGLE_ACCOUNT: AdapterAccount = {
  userId: 'user-1',
  type: 'oauth',
  provider: 'google',
  providerAccountId: 'google-sub-123',
  refresh_token: 'refresh-secret',
  access_token: 'access-secret',
  id_token: 'id-secret',
  expires_at: 1_900_000_000,
  token_type: 'Bearer',
  scope: 'openid email profile',
  session_state: 'state-1',
}

type Call = { method: string; args: unknown[] }

/** A fake base adapter that records what it was asked to persist. */
function fakeAdapter() {
  const calls: Call[] = []
  const rows: AdapterAccount[] = []
  const base = {
    async linkAccount(account: AdapterAccount) {
      calls.push({ method: 'linkAccount', args: [account] })
      rows.push(account)
      return account
    },
    // Not part of today's PrismaAdapter surface; the wrapper must
    // still cover these write paths if an adapter ever exposes them.
    async updateAccount(account: AdapterAccount) {
      calls.push({ method: 'updateAccount', args: [account] })
      return account
    },
    async createAccount(account: AdapterAccount) {
      calls.push({ method: 'createAccount', args: [account] })
      rows.push(account)
      return account
    },
    async unlinkAccount(account: AdapterAccount) {
      calls.push({ method: 'unlinkAccount', args: [account] })
      return account
    },
    async getAccount(providerAccountId: string, provider: string) {
      calls.push({ method: 'getAccount', args: [providerAccountId, provider] })
      // A legacy row, written before the wrapper existed.
      return rows.find((r) => r.providerAccountId === providerAccountId && r.provider === provider) ?? { ...GOOGLE_ACCOUNT }
    },
    async createUser(user: Record<string, unknown>) {
      calls.push({ method: 'createUser', args: [user] })
      return { id: 'user-1', ...user }
    },
    async createSession(session: Record<string, unknown>) {
      calls.push({ method: 'createSession', args: [session] })
      return session
    },
    async getUserByEmail(email: string) {
      calls.push({ method: 'getUserByEmail', args: [email] })
      return { id: 'user-1', email }
    },
  }
  return { base: base as unknown as Adapter, calls, rows }
}

test('linkAccount persists no OAuth tokens, and every other field is untouched', async () => {
  const { base, calls } = fakeAdapter()
  const adapter = withAccountTokensStripped(base)
  const original = { ...GOOGLE_ACCOUNT }
  const returned = await adapter.linkAccount!(GOOGLE_ACCOUNT)

  const persisted = calls.find((c) => c.method === 'linkAccount')!.args[0] as AdapterAccount
  assert.equal(persisted.refresh_token, null)
  assert.equal(persisted.access_token, null)
  assert.equal(persisted.id_token, null)
  assert.equal(persisted.provider, 'google')
  assert.equal(persisted.providerAccountId, 'google-sub-123')
  assert.equal(persisted.userId, 'user-1')
  assert.equal(persisted.type, 'oauth')
  assert.equal(persisted.expires_at, 1_900_000_000)
  assert.equal(persisted.token_type, 'Bearer')
  assert.equal(persisted.scope, 'openid email profile')
  assert.equal(persisted.session_state, 'state-1')
  // The returned account is stripped too, and the caller's object is not mutated.
  assert.equal((returned as AdapterAccount).access_token, null)
  assert.deepEqual(GOOGLE_ACCOUNT, original)
})

test('an update-style account write is stripped the same way', async () => {
  const { base, calls } = fakeAdapter()
  const adapter = withAccountTokensStripped(base) as unknown as {
    updateAccount(a: AdapterAccount): Promise<AdapterAccount>
  }
  await adapter.updateAccount({ ...GOOGLE_ACCOUNT, access_token: 'rotated-secret' })
  const persisted = calls.find((c) => c.method === 'updateAccount')!.args[0] as AdapterAccount
  assert.equal(persisted.access_token, null)
  assert.equal(persisted.refresh_token, null)
  assert.equal(persisted.id_token, null)
  assert.equal(persisted.providerAccountId, 'google-sub-123')
})

test('an account read never surfaces a legacy plaintext token', async () => {
  const { base } = fakeAdapter()
  const adapter = withAccountTokensStripped(base) as unknown as {
    getAccount(providerAccountId: string, provider: string): Promise<AdapterAccount>
  }
  const account = await adapter.getAccount('google-sub-123', 'google')
  assert.equal(account.refresh_token, null)
  assert.equal(account.access_token, null)
  assert.equal(account.id_token, null)
  assert.equal(account.userId, 'user-1')
})

test('non-account adapter methods pass through untouched', async () => {
  const { base, calls } = fakeAdapter()
  const adapter = withAccountTokensStripped(base)

  const user = { email: 'a@example.com', name: 'A' }
  assert.deepEqual(await adapter.createUser!(user as never), { id: 'user-1', ...user })
  assert.deepEqual(calls.find((c) => c.method === 'createUser')!.args[0], user)

  // Sessions are out of scope for F-07's Account fix (JWT strategy;
  // the Session table is never written or read) — the wrapper must
  // not alter session handling in any way.
  const session = { sessionToken: 'session-token-value', userId: 'user-1', expires: new Date('2030-01-01') }
  assert.deepEqual(await adapter.createSession!(session as never), session)
  assert.deepEqual(calls.find((c) => c.method === 'createSession')!.args[0], session)

  assert.deepEqual(await adapter.getUserByEmail!('a@example.com'), { id: 'user-1', email: 'a@example.com' })
  // Methods the base adapter does not have are not invented.
  assert.equal(adapter.getSessionAndUser, undefined)
  assert.equal(adapter.createVerificationToken, undefined)
})

test('stripAccountTokens nulls exactly the three token fields', () => {
  const stripped = stripAccountTokens({ ...GOOGLE_ACCOUNT })
  assert.deepEqual(stripped, { ...GOOGLE_ACCOUNT, refresh_token: null, access_token: null, id_token: null })
  // An account that arrives without tokens (e.g. a credentials link)
  // still stores explicit nulls rather than the fields being skipped.
  const bare = stripAccountTokens({ userId: 'u', type: 'oauth', provider: 'google', providerAccountId: 'x' })
  assert.equal(bare.refresh_token, null)
  assert.equal(bare.access_token, null)
  assert.equal(bare.id_token, null)
})

test('the google-link flow keeps everything it arbitrates on', async () => {
  const { base, rows } = fakeAdapter()
  const adapter = withAccountTokensStripped(base)
  await adapter.linkAccount!({ ...GOOGLE_ACCOUNT })

  // auth.ts's connect-from-settings arbitration looks the row up by
  // (provider, providerAccountId) and reads only userId; the settings
  // state check reads only the row's existence. Both still work on
  // what the wrapper persisted.
  const linked = rows.find((r) => r.provider === 'google' && r.providerAccountId === 'google-sub-123')
  assert.ok(linked, 'the linked row is findable by provider + providerAccountId')
  assert.equal(linkIntentOutcome('user-1', linked.userId), 'connected')
  assert.equal(linkIntentOutcome('someone-else', linked.userId), 'inuse')
  assert.equal(linkIntentOutcome('user-1', null), 'link')
})

test('auth.ts wires the real adapter through the wrapper', () => {
  const authSrc = read('../auth.ts')
  assert.ok(authSrc.includes('withAccountTokensStripped(PrismaAdapter(prisma),'), 'auth.ts wraps the PrismaAdapter with the guarded linker')
  assert.equal(authSrc.includes('adapter: PrismaAdapter(prisma)'), false, 'no unwrapped adapter remains')
})

test('a guarded link refuses a mismatched account and lands through the guarded writer', async () => {
  const { base, rows } = fakeAdapter()
  const guarded: unknown[] = []
  const adapter = withAccountTokensStripped(base, async (account, guard) => {
    guarded.push([account, guard])
    return account
  })
  const identity = { provider: 'google', providerAccountId: 'google-sub-123' }
  await runWithGoogleLinkGuardStore(async () => {
    assert.equal(armGoogleLinkGuard({ userId: 'someone-else', sessionVersion: 3, ...identity }), true)
    await assert.rejects(() => adapter.linkAccount!({ ...GOOGLE_ACCOUNT }))
    // No re-arm in the same request: a second arm would reset the
    // once-only spend after the refusal.
    assert.equal(armGoogleLinkGuard({ userId: 'user-1', sessionVersion: 3, ...identity }), false, 're-arm refuses')
    await assert.rejects(() => adapter.linkAccount!({ ...GOOGLE_ACCOUNT }), 'the spent guard still refuses')
  })
  await runWithGoogleLinkGuardStore(async () => {
    assert.equal(armGoogleLinkGuard({ userId: 'user-1', sessionVersion: 3, ...identity }), true)
    await adapter.linkAccount!({ ...GOOGLE_ACCOUNT })
    assert.equal(armGoogleLinkGuard({ userId: 'user-1', sessionVersion: 3, ...identity }), false, 'no re-arm after landing either')
  })
  assert.equal(rows.length, 0, 'guarded link never reaches the base adapter')
  assert.equal(guarded.length, 1)
  const [account, guard] = guarded[0] as [Record<string, unknown>, unknown]
  assert.equal(account.access_token, null, 'tokens still stripped on the guarded path')
  assert.deepEqual(guard, { userId: 'user-1', sessionVersion: 3, ...identity })
  assert.equal(armGoogleLinkGuard({ userId: 'user-1', sessionVersion: 3, ...identity }), false, 'no store, no arm')
})

test('the guard binds the provider identity and is spent after one write', async () => {
  const { base, rows } = fakeAdapter()
  const guarded: unknown[] = []
  const adapter = withAccountTokensStripped(base, async (account) => {
    guarded.push(account)
    return account
  }) as unknown as {
    linkAccount(a: AdapterAccount): Promise<AdapterAccount>
    createAccount(a: AdapterAccount): Promise<AdapterAccount>
    updateAccount(a: AdapterAccount): Promise<AdapterAccount>
    unlinkAccount(a: AdapterAccount): Promise<AdapterAccount>
  }
  const identity = { provider: 'google', providerAccountId: 'google-sub-123' }
  const arm = () => armGoogleLinkGuard({ userId: 'user-1', sessionVersion: 3, ...identity })
  // A different provider identity than the one arbitrated refuses,
  // even onto the right account.
  await runWithGoogleLinkGuardStore(async () => {
    arm()
    await assert.rejects(() => adapter.linkAccount({ ...GOOGLE_ACCOUNT, providerAccountId: 'other-sub' }))
  })
  await runWithGoogleLinkGuardStore(async () => {
    arm()
    await assert.rejects(() => adapter.linkAccount({ ...GOOGLE_ACCOUNT, provider: 'apple' }))
  })
  // The arbitrated link lands once; a second write under the same
  // arbitration refuses instead of riding it unguarded.
  await runWithGoogleLinkGuardStore(async () => {
    arm()
    await adapter.linkAccount({ ...GOOGLE_ACCOUNT })
    await assert.rejects(() => adapter.linkAccount({ ...GOOGLE_ACCOUNT }))
    await assert.rejects(() => adapter.createAccount({ ...GOOGLE_ACCOUNT }))
  })
  // A future adapter spelling creation createAccount goes through
  // the same guarded writer, never the base adapter.
  await runWithGoogleLinkGuardStore(async () => {
    arm()
    await adapter.createAccount({ ...GOOGLE_ACCOUNT })
  })
  // update/unlink under an armed guard refuse outright: they can
  // reassign or sever identities the arbitration never saw.
  await runWithGoogleLinkGuardStore(async () => {
    arm()
    await assert.rejects(() => adapter.updateAccount({ ...GOOGLE_ACCOUNT, userId: 'someone-else' }))
  })
  await runWithGoogleLinkGuardStore(async () => {
    arm()
    await assert.rejects(() => adapter.unlinkAccount({ ...GOOGLE_ACCOUNT }))
  })
  assert.equal(rows.length, 0, 'no guarded write ever reaches the base adapter')
  assert.equal(guarded.length, 2, 'exactly the two arbitrated creations landed guarded')
  // Unguarded, the future spellings still pass through stripped.
  const created = await adapter.createAccount({ ...GOOGLE_ACCOUNT })
  assert.equal(created.access_token, null)
  assert.equal(rows.length, 1)
})

test('a future account-mutating method refuses under the guard; reads pass through', async () => {
  const calls: string[] = []
  const base = {
    async linkAccount(account: AdapterAccount) { return account },
    // Spellings no current adapter exposes: a future version
    // routing account writes through them must not walk around
    // the guard, while its reads stay available mid-connect.
    async deleteAccount(account: AdapterAccount) { calls.push('deleteAccount'); return account },
    async upsertAccount(account: AdapterAccount) { calls.push('upsertAccount'); return account },
    async deleteUser(id: string) { calls.push('deleteUser'); return { id } },
    async getUserByAccount() { calls.push('getUserByAccount'); return { id: 'user-1' } },
  }
  const adapter = withAccountTokensStripped(base as unknown as Adapter, async (account) => account) as unknown as {
    deleteAccount(a: AdapterAccount): Promise<AdapterAccount>
    upsertAccount(a: AdapterAccount): Promise<AdapterAccount>
    deleteUser(id: string): Promise<unknown>
    getUserByAccount(): Promise<unknown>
  }
  const identity = { provider: 'google', providerAccountId: 'google-sub-123' }
  await runWithGoogleLinkGuardStore(async () => {
    armGoogleLinkGuard({ userId: 'user-1', sessionVersion: 3, ...identity })
    await assert.rejects(() => adapter.deleteAccount({ ...GOOGLE_ACCOUNT }))
    await assert.rejects(() => adapter.upsertAccount({ ...GOOGLE_ACCOUNT }))
    await assert.rejects(() => adapter.deleteUser('user-1'))
    assert.deepEqual(await adapter.getUserByAccount(), { id: 'user-1' }, 'reads pass through guarded')
  })
  assert.deepEqual(calls, ['getUserByAccount'], 'no future write reached the base adapter guarded')
  // Unguarded, the future writes pass through token-stripped.
  const deleted = await adapter.deleteAccount({ ...GOOGLE_ACCOUNT })
  assert.equal(deleted.access_token, null)
  assert.deepEqual(calls, ['getUserByAccount', 'deleteAccount'])
})
