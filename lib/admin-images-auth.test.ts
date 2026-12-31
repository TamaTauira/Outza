import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NextRequest } from 'next/server'
import { GET, POST } from '../app/api/admin/images/route'
import { requireAdmin, type SessionUser } from './session'

const CRON = 'cron-secret-value-0123456789'

function withCronSecret(run: () => Promise<void>) {
  return async () => {
    const previous = process.env.CRON_SECRET
    process.env.CRON_SECRET = CRON
    try {
      await run()
    } finally {
      if (previous === undefined) delete process.env.CRON_SECRET
      else process.env.CRON_SECRET = previous
    }
  }
}

test('admin images rejects the cron secret: the scheduler secret is not an admin credential', withCronSecret(async () => {
  const get = await GET(new NextRequest('http://localhost/api/admin/images', {
    headers: { authorization: `Bearer ${CRON}` },
  }))
  assert.equal(get.status, 401)

  const header = await GET(new NextRequest('http://localhost/api/admin/images', {
    headers: { 'x-cron-secret': CRON },
  }))
  assert.equal(header.status, 401)

  // 'run' would start a paid image pass if the cron branch still authorized it.
  const post = await POST(new NextRequest('http://localhost/api/admin/images', {
    method: 'POST',
    headers: { authorization: `Bearer ${CRON}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'run', limit: 1 }),
  }))
  assert.equal(post.status, 401)
}))

test('admin images rejects anonymous callers', async () => {
  const res = await GET(new NextRequest('http://localhost/api/admin/images'))
  assert.equal(res.status, 401)
})

test('the admin guard accepts an ADMIN session and refuses everyone else', async () => {
  const user = (role: string): SessionUser => ({ id: 'u1', role, email: 'a@example.com', name: 'A', verified: true })
  // The role lookup stands in for the fresh user-row read; it echoes
  // the session role here so this test pins the session-side shape.
  const echoRole = (role: string) => async () => role
  assert.equal(await requireAdmin(async () => user('ADMIN'), echoRole('ADMIN')), null)
  assert.equal((await requireAdmin(async () => user('CONSUMER'), echoRole('CONSUMER')))?.status, 403)
  assert.equal((await requireAdmin(async () => null, echoRole('ADMIN')))?.status, 401)
})

test('the admin guard trusts the fresh row, not the session role claim (F-15)', async () => {
  const user = (role: string): SessionUser => ({ id: 'u1', role, email: 'a@example.com', name: 'A', verified: true })
  // Demoted since the JWT was minted: an ADMIN session claim over a
  // CONSUMER row is refused — the session role alone is not enough.
  assert.equal((await requireAdmin(async () => user('ADMIN'), async () => 'CONSUMER'))?.status, 403)
  // Promoted since the JWT was minted: the row is the authority in
  // both directions.
  assert.equal(await requireAdmin(async () => user('CONSUMER'), async () => 'ADMIN'), null)
  // Missing user row fails closed.
  assert.equal((await requireAdmin(async () => user('ADMIN'), async () => null))?.status, 403)
  // A failed role read fails closed, never open.
  assert.equal(
    (await requireAdmin(async () => user('ADMIN'), async () => { throw new Error('db down') }))?.status,
    403,
  )
  // The lookup is asked about the session user's own id.
  let askedAbout: string | null = null
  await requireAdmin(async () => user('ADMIN'), async (id) => { askedAbout = id; return 'ADMIN' })
  assert.equal(askedAbout, 'u1')
})
