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

test('wiring pin: all three credential doors compare through the dummy-aware helper', () => {
  const doors = ['../auth.ts', '../app/api/auth/login/route.ts', './app-auth.ts']
  for (const door of doors) {
    const source = readFileSync(new URL(door, import.meta.url), 'utf8')
    assert.ok(source.includes('comparePasswordOrDummy('), `${door} must run the dummy-aware compare`)
    assert.ok(!source.includes('bcrypt.compare('), `${door} must not short-circuit around the dummy compare`)
  }
})
