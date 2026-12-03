import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { joinWallNext, postJoinPath, requestedNext, safeNextPath } from './safe-next'

test('safeNextPath keeps in-app paths and drops off-site targets', () => {
  assert.equal(safeNextPath('/promoter', '/'), '/promoter')
  assert.equal(safeNextPath('/local?tab=submit', '/'), '/local?tab=submit')
  assert.equal(safeNextPath('https://evil.example/phish', '/account'), '/account')
  assert.equal(safeNextPath('//evil.example', '/'), '/')
  assert.equal(safeNextPath('/\\evil.example', '/'), '/')
  assert.equal(safeNextPath('javascript:alert(1)', '/'), '/')
  assert.equal(safeNextPath(null, '/account'), '/account')
  assert.equal(safeNextPath('  /saved  ', '/'), '/saved')
  assert.equal(safeNextPath('/accoun\tt', '/'), '/')
  assert.equal(safeNextPath('/accoun\nt', '/'), '/')
  assert.equal(safeNextPath('/accoun\rt', '/'), '/')
  assert.equal(safeNextPath('/account\u0001', '/'), '/')
  assert.equal(safeNextPath('/account\u001f', '/'), '/')
  assert.equal(safeNextPath('/promoter?tab=billing', '/promoter'), '/promoter?tab=billing')
})

test('safeNextPath drops tab/LF/CR values that URL parsing would collapse off-site', () => {
  // WHATWG URL parsing strips tab, LF and CR before parsing, so a value like
  // slash-TAB-slash-slash-host would otherwise resolve to a protocol-relative
  // external URL even though it starts with a single slash here.
  assert.equal(safeNextPath('/\t//evil.example', '/'), '/')
  assert.equal(safeNextPath('/\n//evil.example', '/'), '/')
  assert.equal(safeNextPath('/\r//evil.example', '/'), '/')
  assert.equal(safeNextPath('/\t/evil.example', '/'), '/')
  assert.equal(safeNextPath('/pro\u000bmoter', '/'), '/')
  assert.equal(safeNextPath('/promo ter', '/'), '/')
  assert.equal(safeNextPath('/promoter?tab=promote&package=boost&duration=7', '/'), '/promoter?tab=promote&package=boost&duration=7')
})

test('postJoinPath returns joiners to their context, else home — never /account', () => {
  assert.equal(postJoinPath('/events/abc', 'CONSUMER'), '/events/abc')
  assert.equal(postJoinPath('/saved', 'CONSUMER'), '/saved')
  assert.equal(postJoinPath(null, 'CONSUMER'), '/')
  assert.equal(postJoinPath('', 'CONSUMER'), '/')
  assert.equal(postJoinPath('https://evil.example/phish', 'CONSUMER'), '/')
  assert.equal(postJoinPath('//evil.example', 'CONSUMER'), '/')
  assert.equal(postJoinPath(null, 'PROMOTER'), '/promoter')
  assert.equal(postJoinPath('/promoter/claim/abc', 'PROMOTER'), '/promoter/claim/abc')
  assert.equal(postJoinPath('https://evil.example/phish', 'PROMOTER'), '/promoter')
  // Not even an explicit stale `next=/account` may land a new member on
  // the settings page — that is the C2 failure arriving by another door.
  assert.equal(postJoinPath('/account', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/account?tab=security', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/account', 'PROMOTER'), '/promoter')
  assert.equal(postJoinPath('/account/settings', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/account#security', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/account#security', 'PROMOTER'), '/promoter')
  // A different path that merely starts with the same letters is not the
  // settings page and keeps its context.
  assert.equal(postJoinPath('/accountants-social', 'CONSUMER'), '/accountants-social')
  // Dot segments — literal or percent-encoded — resolve before the
  // comparison, so they cannot disguise the settings page.
  assert.equal(postJoinPath('/./account', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/x/../account', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/%2e/account', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/%2e%2e/account', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/events/../events/abc', 'CONSUMER'), '/events/abc')
  // Tab/LF/CR are stripped by URL parsing downstream ('/accoun\tt' would
  // route to /account); safeNextPath rejects them before any guard runs.
  assert.equal(postJoinPath('/accoun\tt', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/accoun\nt', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/x/..\t/account', 'CONSUMER'), '/')
  // Trailing C0 controls are trimmed by URL parsing downstream, which
  // would turn '/account\u0001' into the settings page at routing time.
  assert.equal(postJoinPath('/account\u0001', 'CONSUMER'), '/')
  assert.equal(postJoinPath('/account\u001f', 'PROMOTER'), '/promoter')
})

test('joinWallNext keeps path + query, degrading to the pathname past the cap', () => {
  assert.equal(joinWallNext('/local?tab=submit'), '/local?tab=submit')
  assert.equal(joinWallNext('/events/abc'), '/events/abc')
  assert.equal(joinWallNext(`/events/abc?ref=${'x'.repeat(400)}`), '/events/abc')
  assert.equal(joinWallNext('https://evil.example/phish'), '/')
  assert.equal(joinWallNext('//evil.example'), '/')
  assert.equal(joinWallNext(null), '/')
  assert.equal(joinWallNext(undefined), '/')
  assert.equal(joinWallNext('/x/../events/abc'), '/events/abc')
})

test('sign-up wiring: no door on the page hardcodes /account (audit v2 C2)', () => {
  const page = readFileSync(new URL('../app/signup/page.tsx', import.meta.url), 'utf8')
  assert.ok(!page.includes('redirectTo="/account"'), 'the Google button must not hardcode /account')
  assert.ok(!page.includes("'/account'"), 'no /account fallback may remain on the sign-up page')
  assert.ok(page.includes("postJoinPath(params.get('next'), role)"), 'the page must resolve its destination via postJoinPath')
  const saved = readFileSync(new URL('./saved.ts', import.meta.url), 'utf8')
  assert.ok(saved.includes('window.location.pathname + window.location.search'), 'the join wall must carry path + query as next, not pathname alone')
  // Door-switching keeps the context (red-review D2): every door-switch
  // link on both auth pages carries the explicit safe next.
  assert.ok(page.includes('signup?next=${encodeURIComponent(explicitNext)}'), 'the event-goer door switch on /signup must carry next')
  assert.ok(page.includes('signup?role=promoter&next=${encodeURIComponent(explicitNext)}'), 'the promoter door switch on /signup must carry next')
  assert.ok(page.includes('destination === requested'), 'the created=1 login handoff must forward only a postJoinPath-surviving next')
  const login = readFileSync(new URL('../app/login/page.tsx', import.meta.url), 'utf8')
  assert.ok(login.includes('signup?role=promoter&next=${encodeURIComponent(explicitNext)}'), 'the promoter door switch on /login must carry next')
  const prompt = readFileSync(new URL('../components/join-prompt.tsx', import.meta.url), 'utf8')
  assert.ok(prompt.includes('joinWallNext(detail?.next)'), 'the join prompt must sanitise the wall next via joinWallNext')
})

test('login accepts next and treats callbackUrl as the same return path', () => {
  assert.equal(requestedNext('/promoter?tab=events', '/account'), '/promoter?tab=events')
  assert.equal(requestedNext(null, '/promoter/invoice/abc'), '/promoter/invoice/abc')
  assert.equal(requestedNext('  ', ''), null)
})
