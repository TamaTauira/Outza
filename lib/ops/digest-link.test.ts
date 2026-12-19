import assert from 'node:assert/strict'
import test from 'node:test'
import { digestEmail } from './digest-mail'
import { consumeDigestLink, digestConfirmPage, digestDecidedPath, digestResultPage, verifyDigestLink, type DigestStore, type StoredDigestItem, type StoredToken } from './digest-link'
import { newDigestToken, tokenHash, verifyDigestToken } from './tokens'

const KEY = 'test-digest-secret-value'

test('digest tokens sign, expire, and reject tampering', () => {
  const now = Date.parse('2026-11-24T00:00:00.000Z')
  const { token, payload } = newDigestToken('item-1', 'approve', now, KEY)
  assert.equal(verifyDigestToken(token, now + 1000, KEY).ok, true)
  assert.equal(verifyDigestToken(token, payload.exp + 1, KEY).ok, false)
  const flipped = `${token.slice(0, -2)}${token.endsWith('a') ? 'b' : 'a'}`
  const bad = verifyDigestToken(flipped, now + 1000, KEY)
  assert.equal(bad.ok, false)
  assert.equal(verifyDigestToken(token, now + 1000, 'another-secret-value').ok, false)
})

function memoryStore(item: StoredDigestItem, tokens: StoredToken[]): DigestStore & { tokens: StoredToken[] } {
  return {
    tokens,
    async findToken(hash) { return tokens.find((row) => row.tokenHash === hash) ?? null },
    async findItem(id) { return id === item.id ? item : null },
    async claimToken(id, at) {
      const row = tokens.find((token) => token.id === id)
      if (!row || row.usedAt) return false
      row.usedAt = at
      return true
    },
    async releaseToken(id) {
      const row = tokens.find((token) => token.id === id)
      if (row) row.usedAt = null
    },
    async markItemTokensUsed(itemId, at) {
      for (const token of tokens) if (token.itemId === itemId && !token.usedAt) token.usedAt = at
    },
    async claimItem(id, status) {
      if (id !== item.id || item.status !== 'OPEN') return false
      item.status = status
      return true
    },
    async releaseItem(id) { if (id === item.id) item.status = 'OPEN' },
  }
}

test('a digest link works once', async () => {
  const now = Date.parse('2026-11-24T11:00:00.000Z')
  const approve = newDigestToken('item-9', 'approve', now, KEY)
  const decline = newDigestToken('item-9', 'decline', now, KEY)
  const item: StoredDigestItem = {
    id: 'item-9',
    status: 'OPEN',
    summary: 'Publish the trivia night.',
    payload: { approveAction: 'publish', declineAction: 'keep-hidden', eventId: 'evt' },
  }
  const store = memoryStore(item, [
    { id: 't1', tokenHash: tokenHash(approve.token), itemId: 'item-9', action: 'approve', expiresAt: new Date(approve.payload.exp), usedAt: null },
    { id: 't2', tokenHash: tokenHash(decline.token), itemId: 'item-9', action: 'decline', expiresAt: new Date(decline.payload.exp), usedAt: null },
  ])
  const applied: string[] = []
  const previous = process.env.OPS_DIGEST_SECRET
  process.env.OPS_DIGEST_SECRET = KEY
  try {
    const first = await consumeDigestLink({
      token: approve.token,
      now,
      store,
      apply: async (_item, action) => { applied.push(action) },
    })
    assert.equal(first.status, 'applied')
    assert.deepEqual(applied, ['approve'])
    assert.equal(item.status, 'APPROVED')
    const second = await consumeDigestLink({
      token: approve.token,
      now: now + 1000,
      store,
      apply: async () => { applied.push('again') },
    })
    assert.equal(second.status, 'used')
    const other = await consumeDigestLink({
      token: decline.token,
      now: now + 1000,
      store,
      apply: async () => { applied.push('decline') },
    })
    assert.equal(other.status, 'used')
    assert.deepEqual(applied, ['approve'])
  } finally {
    if (previous == null) delete process.env.OPS_DIGEST_SECRET
    else process.env.OPS_DIGEST_SECRET = previous
  }
})

test('the approvals email names VibePeep and keeps the logo', () => {
  const mail = digestEmail({
    items: [{ summary: 'Trivia night may be a duplicate.', approveUrl: 'https://vibepeep.example/api/ops/digest?token=approve', declineUrl: 'https://vibepeep.example/api/ops/digest?token=decline' }],
    handled: 12,
    extra: 0,
    undoUrl: 'https://vibepeep.example/admin/ops',
  })
  assert.match(mail.subject, /VibePeep/)
  assert.equal(/Outza/.test(mail.subject), false)
  const visible = mail.html.replace(/<[^>]+>/g, ' ')
  assert.equal(/Outza/i.test(visible), false)
  assert.match(mail.html, /token=approve/)
  assert.match(mail.html, /Bots handled 12/)
  assert.match(mail.html, /vibepeep-mascot|vibepeep-icon|VibePeep/)
  const page = digestResultPage({ status: 'used' })
  assert.match(page, /vibepeep-icon/)
  assert.equal(/Outza/i.test(page), false)
})

function digestFixture(now: number) {
  const approve = newDigestToken('item-9', 'approve', now, KEY)
  const decline = newDigestToken('item-9', 'decline', now, KEY)
  const item: StoredDigestItem = {
    id: 'item-9',
    status: 'OPEN',
    summary: 'Publish the trivia night.',
    payload: { approveAction: 'publish', declineAction: 'keep-hidden', eventId: 'evt' },
  }
  const store = memoryStore(item, [
    { id: 't1', tokenHash: tokenHash(approve.token), itemId: 'item-9', action: 'approve', expiresAt: new Date(approve.payload.exp), usedAt: null },
    { id: 't2', tokenHash: tokenHash(decline.token), itemId: 'item-9', action: 'decline', expiresAt: new Date(decline.payload.exp), usedAt: null },
  ])
  return { approve, decline, item, store }
}

async function withDigestSecret(fn: () => Promise<void>): Promise<void> {
  const previous = process.env.OPS_DIGEST_SECRET
  process.env.OPS_DIGEST_SECRET = KEY
  try {
    await fn()
  } finally {
    if (previous == null) delete process.env.OPS_DIGEST_SECRET
    else process.env.OPS_DIGEST_SECRET = previous
  }
}

// F-05: the emailed link's GET verifies and renders a confirmation; only
// the POST consumes. These tests pin that split at the lib layer the route
// wraps (GET -> verifyDigestLink + digestConfirmPage, POST -> consumeDigestLink).
test('verifying a digest link (the GET) leaves the token fully usable for the POST', async () => {
  const now = Date.parse('2026-11-24T11:00:00.000Z')
  const { approve, item, store } = digestFixture(now)
  await withDigestSecret(async () => {
    const seen = await verifyDigestLink({ token: approve.token, now, store })
    assert.equal(seen.status, 'ready')
    if (seen.status !== 'ready') return
    assert.equal(seen.action, 'approve')
    assert.equal(seen.item.id, 'item-9')
    // Nothing consumed, nothing decided: a scanner prefetch is harmless.
    assert.equal(store.tokens.find((row) => row.id === 't1')?.usedAt, null)
    assert.equal(item.status, 'OPEN')
    // The confirmation page names the action and the item, and posts the token.
    const page = digestConfirmPage({ action: seen.action, item: seen.item, token: approve.token })
    assert.match(page, /<form method="post" action="\/api\/ops\/digest"/)
    assert.match(page, new RegExp(`name="token" value="${approve.token.replace(/\./g, '\\.')}"`))
    assert.match(page, /Approve this item\?/)
    assert.match(page, /Publish the trivia night\./)
    assert.match(page, /Confirm — approve this item/)
    assert.match(page, /noindex/)
    // A repeated verify (another prefetch) still leaves it usable.
    const again = await verifyDigestLink({ token: approve.token, now: now + 1000, store })
    assert.equal(again.status, 'ready')
    // The POST with the same token then applies, exactly once.
    const applied: string[] = []
    const posted = await consumeDigestLink({
      token: approve.token,
      now: now + 2000,
      store,
      apply: async (_item, action) => { applied.push(action) },
    })
    assert.equal(posted.status, 'applied')
    assert.deepEqual(applied, ['approve'])
    assert.equal(item.status, 'APPROVED')
    const secondPost = await consumeDigestLink({
      token: approve.token,
      now: now + 3000,
      store,
      apply: async () => { applied.push('again') },
    })
    assert.equal(secondPost.status, 'used')
    assert.deepEqual(applied, ['approve'])
  })
})

test('verifying a used, expired or invalid digest link is not ready and renders no form', async () => {
  const now = Date.parse('2026-11-24T11:00:00.000Z')
  const { approve, decline, item, store } = digestFixture(now)
  await withDigestSecret(async () => {
    // Expired: past the token's 14-day expiry.
    const expired = await verifyDigestLink({ token: approve.token, now: approve.payload.exp + 1, store })
    assert.equal(expired.status, 'expired')
    // Invalid: tampered signature, and a well-signed token with no stored row.
    const flipped = `${approve.token.slice(0, -2)}${approve.token.endsWith('a') ? 'b' : 'a'}`
    assert.equal((await verifyDigestLink({ token: flipped, now, store })).status, 'invalid')
    const orphan = newDigestToken('item-404', 'approve', now, KEY)
    assert.equal((await verifyDigestLink({ token: orphan.token, now, store })).status, 'invalid')
    // Used: spend the token through the consume path, then verify again.
    const posted = await consumeDigestLink({ token: approve.token, now, store, apply: async () => {} })
    assert.equal(posted.status, 'applied')
    assert.equal((await verifyDigestLink({ token: approve.token, now: now + 1000, store })).status, 'used')
    // Item already decided by another path: its other link is not ready either.
    assert.equal(item.status, 'APPROVED')
    assert.equal((await verifyDigestLink({ token: decline.token, now: now + 1000, store })).status, 'used')
    // None of those states is a confirmation: the result pages carry no form.
    for (const status of ['used', 'expired', 'invalid', 'unconfigured'] as const) {
      assert.equal(/<form/.test(digestResultPage({ status })), false, `${status} page must not render a form`)
    }
  })
})

test('consuming with an invalid token applies nothing', async () => {
  const now = Date.parse('2026-11-24T11:00:00.000Z')
  const { approve, item, store } = digestFixture(now)
  await withDigestSecret(async () => {
    const applied: string[] = []
    const flipped = `${approve.token.slice(0, -2)}${approve.token.endsWith('a') ? 'b' : 'a'}`
    const result = await consumeDigestLink({
      token: flipped,
      now,
      store,
      apply: async () => { applied.push('nope') },
    })
    assert.equal(result.status, 'invalid')
    assert.deepEqual(applied, [])
    assert.equal(item.status, 'OPEN')
    assert.equal(store.tokens.find((row) => row.id === 't1')?.usedAt, null)
  })
})

test('the confirmation page escapes the item summary', () => {
  const page = digestConfirmPage({
    action: 'decline',
    item: { id: 'item-1', status: 'OPEN', summary: 'Gig <script>alert(1)</script> & "quotes"', payload: null },
    token: 'body.sig',
  })
  assert.match(page, /Decline this item\?/)
  assert.match(page, /&lt;script&gt;/)
  assert.equal(page.includes('<script>alert(1)</script>'), false)
  assert.match(page, /Confirm — decline this item/)
})

test('an applied email decision lands on the Operations queue with the item marked', () => {
  assert.equal(digestDecidedPath('item-9'), '/admin/ops?decided=item-9')
  assert.equal(digestDecidedPath('item 9/x'), '/admin/ops?decided=item%209%2Fx')
})
