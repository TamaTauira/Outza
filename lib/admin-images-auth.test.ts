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
  assert.equal(await requireAdmin(async () => user('ADMIN')), null)
  assert.equal((await requireAdmin(async () => user('CONSUMER')))?.status, 403)
  assert.equal((await requireAdmin(async () => null))?.status, 401)
})
