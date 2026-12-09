import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Pre-release re-run P1-020 / DTR-1 / P1-021: a superseded session (the
// user row deleted, or sessionVersion bumped by a password change or
// account closure) was stripped in place by the jwt callback — id '',
// role gone, but name and email kept, and no svAt stamp — so the shape
// was permanent for the cookie's life. /api/auth/session kept
// presenting the person as signed in while every protected API
// answered 401, the stranded session could not even change its own
// password to recover, and /account crashed installing the 401 body
// as the profile. The fix invalidates instead of stripping, and the
// account page guards its profile fetch. These pins keep both halves
// from regressing silently.

test('a revoked session is invalidated, never stripped in place', () => {
  const auth = read('../auth.ts')
  // The strip shape must never come back: no blanking of the token id
  // while the rest of the token (name, email) survives.
  assert.ok(!auth.includes("token.id = ''"), 'jwt callback must not blank token.id in place')
  // The revalidation failure arm (row gone, or sessionVersion mismatch)
  // ends the session by returning null from the jwt callback.
  const arm = auth.match(/if \(!row \|\| row\.sessionVersion !==[\s\S]*?\n      \}/)
  assert.ok(arm, 'revalidation failure arm not found in auth.ts')
  assert.ok(arm[0].includes('return null'), 'revocation arm must return null to end the session')
  assert.ok(!arm[0].includes('return token'), 'revocation arm must not return the stripped token')
})

test('a transient database failure still keeps the current token', () => {
  const auth = read('../auth.ts')
  // The catch arm (row === undefined) is deliberately different from
  // revocation: a database blip must not sign everyone out.
  const arm = auth.match(/if \(row === undefined\) \{[\s\S]*?\n      \}/)
  assert.ok(arm, 'database-error arm not found in auth.ts')
  assert.ok(arm[0].includes('return token'), 'database-error arm must keep the token')
})

test('a healthy revalidation still refreshes the token from the row', () => {
  const auth = read('../auth.ts')
  assert.ok(auth.includes('token.role = row.role'), 'success arm must refresh the role')
  assert.ok(auth.includes('token.name = row.name'), 'success arm must refresh the name')
  assert.ok(auth.includes('token.svAt = Date.now()'), 'success arm must stamp the revalidation time')
})

test('the account page never installs an error body as the profile', () => {
  const client = read('../app/account/account-client.tsx')
  const load = client.match(/const load = useCallback\(async \(\) => \{[\s\S]*?\n  \}, \[\]\)/)
  assert.ok(load, 'account load() not found')
  // /api/me is checked with r.ok before its body is read as a profile,
  // and a failed load leaves for the sign-in door (the same target the
  // server page redirects to) instead of rendering a half-profile.
  assert.ok(load[0].includes('if (!meRes.ok)'), 'load() must check the /api/me response status')
  assert.ok(load[0].includes("window.location.href = '/login?next=/account'"), 'load() must redirect to sign-in on a failed profile fetch')
  assert.ok(load[0].indexOf('if (!meRes.ok)') < load[0].indexOf('setMe('), 'the status guard must run before any profile is installed')
})
