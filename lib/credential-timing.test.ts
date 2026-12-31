import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import bcrypt from 'bcryptjs'
import { comparePasswordOrDummy, DUMMY_PASSWORD_HASH } from './credential-timing'

test('the dummy is a valid cost-10 bcrypt hash (signup cost parity)', () => {
  assert.match(DUMMY_PASSWORD_HASH, /^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/)
})

test('no stored hash: the compare still runs and the answer is always false', async () => {
  assert.equal(await comparePasswordOrDummy('anything at all', null), false)
  assert.equal(await comparePasswordOrDummy('anything at all', undefined), false)
  assert.equal(await comparePasswordOrDummy('', null), false)
})

test('a stored hash behaves exactly like a plain bcrypt compare', async () => {
  const stored = await bcrypt.hash('correct horse battery staple', 10)
  assert.equal(await comparePasswordOrDummy('correct horse battery staple', stored), true)
  assert.equal(await comparePasswordOrDummy('wrong horse', stored), false)
})

test('wiring pin: empty credentials are refused before the dummy compare at every door', () => {
  // H1: an empty-email/empty-password attempt must never reach the
  // cost-10 dummy compare (unbounded CPU on a public endpoint); no
  // account matches empty credentials, so early refusal enumerates
  // nothing. auth.ts already had this shape; the other two doors now
  // match it.
  for (const door of ['../auth.ts', '../app/api/auth/login/route.ts', './app-auth.ts']) {
    const source = readFileSync(new URL(door, import.meta.url), 'utf8')
    const refusalAt = source.indexOf('if (!email || !password)')
    const compareAt = source.indexOf('comparePasswordOrDummy(')
    assert.ok(refusalAt !== -1, `${door} must refuse empty credentials explicitly`)
    assert.ok(compareAt !== -1 && refusalAt < compareAt, `${door} refusal must precede the compare`)
  }
})

test('wiring pin: all three credential doors compare through the dummy-aware helper', () => {
  const doors = ['../auth.ts', '../app/api/auth/login/route.ts', './app-auth.ts']
  for (const door of doors) {
    const source = readFileSync(new URL(door, import.meta.url), 'utf8')
    assert.ok(source.includes('comparePasswordOrDummy('), `${door} must run the dummy-aware compare`)
    assert.ok(!source.includes('bcrypt.compare('), `${door} must not short-circuit around the dummy compare`)
  }
})
