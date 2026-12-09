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
// from regressing silently. They are source pins, not behavioural
// proof: the jwt callback is coupled to Prisma and cannot be executed
// in this harness, so the live behaviour is verified by the release
// battery against the deployed artefact, not by this file.

test('a revoked session is invalidated, never stripped in place', () => {
  const auth = read('../auth.ts')
  // The strip shape must never come back: no blanking of the token id
  // (in any spelling) while the rest of the token (name, email)
  // survives, and no deleting the id off the token either.
  assert.ok(!/token\.id\s*=\s*(''|""|``)/.test(auth), 'jwt callback must not blank token.id in place')
  assert.ok(!auth.includes('delete token.id'), 'jwt callback must not delete token.id')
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
  // A 401 from /api/me (session gone or revoked) leaves for the sign-in
  // door — the same target the server page redirects to — instead of
  // installing the error body as a profile and rendering a half-profile.
  // The redirect is scoped to 401: any other failure is server trouble,
  // which must not bounce a valid session to the sign-in door.
  assert.ok(load[0].includes('if (meRes.status === 401)'), 'load() must redirect on a 401 from /api/me')
  assert.ok(load[0].includes("window.location.href = '/login?next=/account'"), 'load() must redirect to sign-in on a 401')
  assert.ok(load[0].indexOf('if (meRes.status === 401)') < load[0].indexOf('setMe('), 'the 401 guard must run before any profile is installed')
  // Bodies are only read from OK responses, friends included.
  assert.ok(load[0].includes('meRes.ok ? await meRes.json()'), 'load() must only read the /api/me body from an OK response')
  assert.ok(load[0].includes('friendsRes.ok ? await friendsRes.json()'), 'load() must only read the /api/friends body from an OK response')
})

test('a password change re-mints the acting session instead of condemning it', () => {
  const client = read('../app/account/account-client.tsx')
  // The password route bumps sessionVersion, revoking every existing
  // session — the acting one too. The change handler must re-establish
  // this session with the new password (the helper the login page
  // uses), or the person who just changed their password is signed out
  // silently at the next revalidation. If re-minting fails, the handler
  // leaves for the sign-in door rather than leaving a doomed session.
  assert.ok(client.includes("import { establishSession } from '@/lib/establish-session'"), 'account client must import the session re-establishment helper')
  const change = client.match(/const change = async \(e: React\.FormEvent\) => \{[\s\S]*?\n  \}/)
  assert.ok(change, 'SecurityCard change handler not found')
  assert.ok(change[0].includes('await establishSession(email, next)'), 'password change must re-mint the acting session with the new password')
  assert.ok(change[0].includes("window.location.href = '/login?next=/account'"), 'a failed re-mint must leave for the sign-in door')
  assert.ok(change[0].indexOf('establishSession(email, next)') < change[0].indexOf("toast.success('Password updated')"), 'the re-mint must happen before success is reported')
})
