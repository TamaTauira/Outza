import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { digestConfirmParams, verifyDigestConfirm } from './digest-capture'

// B3 (email capture & the return engine) pins. The audits found zero email
// capture anywhere and every member retention channel defaulting OFF and
// buried. D4 settled the original posture — a pre-ticked digest opt-in at
// sign-up — and the Children's Online Privacy Code P0 batch (2026-12-14)
// retired the pre-tick: the box now starts unticked and only an
// affirmative tick enrols. The day-before nudge still arms with the
// first save.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('a confirmation link verifies for the address, city and year it was minted for', () => {
  const now = new Date('2026-12-02T00:00:00Z')
  const p = digestConfirmParams('person@example.com', 'Melbourne', 1990, now)
  assert.deepEqual(verifyDigestConfirm(p, now), { email: 'person@example.com', city: 'Melbourne', birthYear: 1990 })
})

test('a tampered or expired confirmation link does not verify', () => {
  const now = new Date('2026-12-02T00:00:00Z')
  const p = digestConfirmParams('person@example.com', 'Melbourne', 1990, now)
  assert.equal(verifyDigestConfirm({ ...p, c: 'Sydney' }, now), null, 'city is inside the signature')
  assert.equal(verifyDigestConfirm({ ...p, e: 'other@example.com' }, now), null, 'address is inside the signature')
  assert.equal(verifyDigestConfirm({ ...p, y: '1985' }, now), null, 'the declared year is inside the signature')
  assert.equal(verifyDigestConfirm({ ...p, k: 'x'.repeat(p.k.length) }, now), null, 'a forged signature fails')
  const eightDaysOn = new Date(now.getTime() + 8 * 86400e3)
  assert.equal(verifyDigestConfirm(p, eightDaysOn), null, 'links expire after 7 days')
  assert.equal(verifyDigestConfirm({}, now), null, 'missing fields fail closed')
})

test('the capture block sits on Home, Local, the About hub and the 404', () => {
  assert.ok(read('../components/home-client.tsx').includes('<DigestCapture city={city}'), 'home carries the capture after the Spotlight rail')
  assert.ok(read('../app/local/local-client.tsx').includes('<DigestCapture city={city}'), 'Local carries the capture in its browse flow')
  assert.ok(read('../app/about/page.tsx').includes('<DigestCapture'), 'the About hub carries the capture in its Weekly digest section (footer slim-down, 2026-12-04)')
  assert.ok(!read('../components/site-footer.tsx').includes('<DigestCapture'), 'the slim footer no longer carries the capture (2026-12-04)')
  assert.ok(read('../app/not-found.tsx').includes('<DigestCapture'), 'the 404 carries the capture')
  const block = read('../components/digest-capture.tsx')
  assert.ok(block.includes('every Thursday. Free.'), 'the capture sells the Thursday digest')
  assert.ok(block.includes("status !== 'unauthenticated'"), 'the capture is for signed-out visitors; members use account settings')
})

test('N3: the join variant is the compact cut on the same subscribe path', () => {
  const block = read('../components/digest-capture.tsx')
  assert.ok(block.includes('weekend, every Thursday.`'), 'the join line is the audit line, city-aware, without the card’s “Free.”')
  assert.ok(block.includes("DIGEST_CAPTURE_JOIN_BUTTON = 'Join free'"), 'the join button reads Join free')
  assert.equal(
    block.split('/api/digest/subscribe').length - 1,
    1,
    'one subscribe call site: the join variant reuses the capture’s submit path, no second endpoint',
  )
})

test('the APP 5 collection notice travels with the capture in both variants', () => {
  const block = read('../components/digest-capture.tsx')
  assert.ok(block.includes('DIGEST_COLLECTION_NOTICE'), 'the capture defines the collection notice')
  assert.ok(block.includes('Submitting just sends you a confirmation email — you’re not subscribed until you tap the link in it'), 'the notice states the double opt-in fact')
  assert.ok(block.includes('Unsubscribe anytime'), 'the notice states unsubscribe')
  assert.equal(
    block.split('<DigestCollectionNotice />').length - 1,
    2,
    'the notice renders under the form in both the card and join variants',
  )
})

test('Children’s Code P0 at sign-up: the digest box starts unticked and only an affirmative tick enrols', () => {
  const page = read('../app/signup/page.tsx')
  assert.ok(page.includes('const [digestOptIn, setDigestOptIn] = useState(false)'), 'the digest box starts unticked')
  assert.ok(!page.includes('const [digestOptIn, setDigestOptIn] = useState(true)'), 'the pre-ticked default must not return')
  assert.ok(page.includes('Email me the weekly digest'), 'the offer is stated on the form')
  assert.ok(page.includes('digestOptIn'), 'the form sends the box state')
  // The enrolment rule lives in lib/account-signup, shared by the web
  // sign-up door and the native-app register door; pin the rule there
  // and pin both doors to the shared implementation.
  const signup = read('./account-signup.ts')
  assert.ok(signup.includes("role === 'CONSUMER' && body.digestOptIn === true"), 'only a presented, affirmatively ticked box enrols an event-goer')
  assert.ok(read('../app/api/signup/route.ts').includes('registerAccount('), 'the web sign-up door delegates to the shared registration')
  assert.ok(read('../app/api/app/v1/auth/register/route.ts').includes('registerAccount('), 'the app register door delegates to the shared registration')
  const auth = read('../auth.ts')
  // Children's Code P0 (P0-PLAN §1.2): the Google door's tick is no
  // longer applied at account creation — the account is
  // activation-pending until the age step, which reads the cookie and
  // applies an affirmative tick in the same write as the year.
  assert.ok(!auth.includes('emailOptIn: true'), 'a Google sign-up is not enrolled at creation — enrolment waits for activation')
  assert.ok(auth.includes('vp-auth-digest'), 'auth.ts documents the deferred tick and its cookie')
  const gate = read('../components/age-gate.tsx')
  assert.ok(gate.includes("=== 'vp-auth-digest=1'"), 'the age step applies only an affirmative tick')
  assert.ok(gate.includes('emailOptIn: true'), 'the tick lands in the same write as the declared year')
  const button = read('../components/google-button.tsx')
  assert.ok(button.includes('vp-auth-digest'), 'the form’s Google button carries the box state')
  assert.ok(button.includes("digestOptIn ? '1' : '0'"), 'the cookie stamps the box’s actual state, so an unticked box stamps 0')
  assert.ok(button.includes('Max-Age=86400'), 'the cookie lives until the age step completes, not ten minutes')
})

test('enrolment paths respect role and QA: confirm and the first-save arm are event-goer only', () => {
  const confirm = read('../app/api/digest/confirm/route.ts')
  assert.ok(confirm.includes("user.role !== 'CONSUMER'"), 'a promoter account is not digest-enrolled at confirm')
  assert.ok(confirm.includes('isQaAccountEmail'), 'QA addresses are never enrolled at confirm')
  assert.ok(confirm.includes('preferredCities = [confirmed.city'), 'the confirmed city leads the digest’s cities')
  assert.ok(confirm.includes('user.birthYear == null'), 'the declared year is stored only into an account that has none (P0-PLAN §1.3)')
  const subscribe = read('../app/api/digest/subscribe/route.ts')
  assert.ok(subscribe.includes('parseBirthYear(body.birthYear)'), 'the funnel door requires the year before anything is sent')
  assert.ok(subscribe.includes('digestConfirmUrl(email, city, yearCheck.year)'), 'the declared year rides the confirmation link')
  const saved = read('../app/api/me/saved/route.ts')
  assert.ok(saved.includes("prefs.role === 'CONSUMER'"), 'the reminder arm is event-goers only')
  assert.ok(saved.includes('isQaAccountEmail(me.email)'), 'the reminder arm never enrols a QA account')
  const watch = read('../lib/watch-mail.ts')
  assert.ok(watch.includes('if (isQaAccountEmail(user.email)) { skipped++; return }'), 'the reminder sender itself refuses QA addresses')
  // Children's Code P0 (red review H1): the watch digest and the
  // saved-event reminders are marketing mail, so both send paths
  // exclude an account with no birth year on record.
  assert.ok(watch.includes("where: { ...liveSubscriberWhere(), birthYear: { not: null } }"), 'the watch digest excludes unascertained accounts (§1.5)')
  assert.ok(watch.includes("where: { reminderOptIn: true, birthYear: { not: null } }"), 'the reminder sender excludes unascertained accounts (§1.5)')
  assert.ok(confirm.includes('where: { id: user.id, birthYear: null }'), 'the funnel year store is conditional in the write itself, never overwriting a declared year (M2)')
  // Red review H2: opens/clicks are recorded — and click history is
  // used — only through the age-gated helper, never the raw flag.
  const nlc = read('../app/api/nl/c/route.ts')
  assert.ok(nlc.includes('emailActivityAllowed'), 'the click logger gates on age state, not the raw flag (H2)')
  const nlo = read('../app/api/nl/o/route.ts')
  assert.ok(nlo.includes('emailActivityAllowed'), 'the open pixel gates on age state, not the raw flag (H2)')
  const rank = read('../lib/newsletter/rank.ts')
  assert.ok(rank.includes('emailActivityAllowed'), 'digest ranking pulls click history only for ascertained adults (H2)')
})

test('confirmation completes on a deliberate tap, never on page load', () => {
  const page = read('../app/digest/confirm/page.tsx')
  assert.ok(page.includes('onClick={confirm}'), 'the confirm page enrols from its button')
  assert.ok(page.includes('Nothing enrols on page load'), 'the deliberate-tap rule is stated where it is enforced')
  assert.ok(!page.includes('useEffect'), 'no effect may fire the enrolment')
})

test('D4 at first save: the day-before nudge arms, guarded against re-arming an opt-out', () => {
  const route = read('../app/api/me/saved/route.ts')
  assert.ok(route.includes('priorSaves === 0'), 'arming is judged on the first save only')
  assert.ok(route.includes('reminderOptIn: true'), 'the first save arms the nudge')
  assert.ok(route.includes("'REMINDER-ARM'"), 'the arm leaves a durable marker and honours one')
  const me = read('../app/api/me/route.ts')
  assert.ok(me.includes("b.reminderOptIn === false"), 'switching the nudge off in the account writes the marker')
  assert.ok(me.includes("'REMINDER-ARM'"), 'the opt-out marker is the one the arm checks')
  assert.ok(me.includes('data.reminderOptIn = false'), 'upgrading to promoter clears a consumer-era reminder opt-in')
})

test('the account Email card speaks plainly and drops the buried double-gate copy', () => {
  const page = read('../app/account/account-client.tsx')
  assert.ok(!page.includes('Nothing is sent until you tick a box'), 'the old buried-posture lede must not return')
  assert.ok(!page.includes('Off until you tick it'), 'the false double-gate claim must not return')
  assert.ok(page.includes('switches on when you save your first event'), 'the card states the D4 arming behaviour')
  assert.ok(page.includes('Weekly lands on Thursdays'), 'the card states the Thursday cadence')
})

test('the digest runner sends the weekly digest on Thursdays', () => {
  const runner = read('./digest.ts')
  assert.ok(runner.includes('digestDue('), 'due-ness comes from the schedule module')
  assert.ok(!runner.includes('INTERVAL_MS'), 'the sign-up-anniversary cadence must not return')
})
