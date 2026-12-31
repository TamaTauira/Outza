import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { defaultPlanName } from './together'
import { heldBackTitle } from './community-shared'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('defaultPlanName names an unnamed plan for its first event (R-37)', () => {
  assert.equal(defaultPlanName('Jazz in the Park'), 'Jazz in the Park')
  assert.equal(defaultPlanName('  spaced   out  '), 'spaced out')
  assert.equal(defaultPlanName('x'.repeat(120)).length, 80)
})

test('defaultPlanName falls back to the crew label (R-37)', () => {
  assert.equal(defaultPlanName(null), 'Crew plan')
  assert.equal(defaultPlanName(undefined), 'Crew plan')
  assert.equal(defaultPlanName('   '), 'Crew plan')
  assert.equal(defaultPlanName(42 as unknown as string), 'Crew plan')
})

test('plan creation no longer demands a name (R-37)', () => {
  const server = read('./together-server.ts')
  assert.ok(server.includes('defaultPlanName(firstEvent?.title)'), 'createPlan must default the name from the first event')
  const createStart = server.indexOf('export async function createPlan')
  const createEnd = server.indexOf('export async function addEvents')
  const create = server.slice(createStart, createEnd)
  assert.ok(!create.includes("return { error: 'Give the plan a name'"), 'createPlan must not 400 on a missing name')
  assert.ok(server.includes('export async function renamePlan'), 'renamePlan must exist for share-time naming')
  assert.ok(server.includes('Only the person who made this plan can rename it'), 'rename must be creator-only')
  const route = read('../app/api/together/[token]/route.ts')
  assert.ok(route.includes('export async function PATCH'), 'the plan route must expose PATCH for rename')
})

test('starting a plan from an event takes one tap, no name form (R-37)', () => {
  const panel = read('../components/add-to-plan.tsx')
  assert.ok(!panel.includes('required placeholder="New plan name"'), 'the panel name field must not be required')
  assert.ok(panel.includes('placeholder="New plan name (optional)"'), 'the panel name field must say it is optional')
  const home = read('../app/together/together-home.tsx')
  assert.ok(!home.includes('required maxLength={80}'), 'the Together home form must not require a name')
  assert.ok(home.includes('Start a blank plan'), 'the form is optional polish under its own heading')
  assert.ok(home.indexOf('Your plans') < home.indexOf('Start a blank plan'), 'your plans come before the form')
  assert.ok(home.includes('<ExampleCard surface="together"'), 'example plans must live in the one dismissible example card (audit v3 N12)')
  assert.ok(home.includes('label="Example plans"'), 'the example card must be labelled as examples')
  assert.ok(home.includes('formatDate(plan.planDate)'), 'plan rows must not print raw ISO dates')
})

test('the plan page asks the creator for the name at share time (R-37)', () => {
  const client = read('../app/together/[token]/plan-client.tsx')
  assert.ok(client.includes("method: 'PATCH'"), 'rename must PATCH the plan route')
  assert.ok(client.includes('Save name'), 'the share row must carry the rename action')
  assert.ok(client.includes("formatDate(plan.planDate, 'detail')"), 'the plan meta line must not print a raw ISO date')
})

test('EmptyState can label its examples (R-37)', () => {
  const empty = read('../components/ui/empty-state.tsx')
  assert.ok(empty.includes('examplesLabel?: string'), 'examplesLabel must be an optional prop')
  assert.ok(empty.includes('{examplesLabel}'), 'the label must render above the examples')
})

test('Ask collapses its suggestions once an ask is in flight or answered (R-17/R-38)', () => {
  const bar = read('../components/ai-search-bar.tsx')
  assert.ok(bar.includes('const showChips = chips && !data && !plan && !busy && !planBusy'), 'chip groups must step aside on submit')
  assert.ok(bar.includes('{showChips && ('), 'the chip groups must render on showChips')
  assert.ok(bar.includes('fetchWithTimeout'), 'Ask fetches must be time-bounded so a hang still answers')
  assert.ok(bar.includes("'bg-card text-foreground ring-1 ring-border focus-within:ring-2 focus-within:ring-primary/50'"), 'the sheet surface must not carry the heavy debug-style ring')
  assert.ok(bar.includes("'bg-white text-[var(--vp-on-light)] ring-2 ring-primary/50 focus-within:ring-primary'"), 'the hero light surface keeps its ring (B6 distinction)')
})

test('the Ask sheet carries no visible preamble (R-38)', () => {
  const sheet = read('../components/ask-sheet.tsx')
  assert.ok(sheet.includes('descriptionClassName="sr-only"'), 'the explanation is the accessible description only')
  assert.ok(!sheet.includes('underline-offset-2'), 'the visible preamble with its Itinerary link is gone')
})

test('Ask answers pass through the shared private-gathering hold (R-45 on Ask)', () => {
  const route = read('../app/api/ai-search/route.ts')
  assert.match(route, /import \{[^}]*\bheldBackTitle\b[^}]*\} from '@\/lib\/community-shared'/, 'Ask must use the shared predicate, not a fork')
  assert.ok(route.includes('if (heldBackTitle(e.title)) return false'), 'candidate rows must be held inside run(), so every pass is covered')
})

test('heldBackTitle holds the private/institutional class and nothing else (R-45)', () => {
  for (const title of [
    'Loreto Year 6 Graduation Dinner - Class of 2026',
    'Riverside College Graduation Ball',
    'St Mary’s School Formal 2026',
    'Invite-Only Gala Opening',
    'Smith Family Private Party',
    'End of Year Private Function',
  ]) {
    assert.equal(heldBackTitle(title), true, `expected held back: ${title}`)
  }
  for (const title of [
    'The Birthday Party by Harold Pinter',
    'Graduation Exhibition — Class of 2026',
    'A Very Merry Unbirthday Party',
    'Baby Shower Expo 2026',
    'Formal Fridays: Jazz & Wine Night',
    'School of Rock — The Musical',
  ]) {
    assert.equal(heldBackTitle(title), false, `expected public: ${title}`)
  }
})

test('/ask is a real route and guessed account routes alias to /account (R-50)', () => {
  const ask = read('../app/ask/page.tsx')
  assert.ok(ask.includes("router.replace('/')"), '/ask lands on Explore')
  // The open intent must survive the navigation: the page unmounts when
  // its replace commits, so it hands over through sessionStorage and
  // the BottomNav — which only mounts with the board chrome — consumes
  // the flag on mount. A dispatch from the dying page would be dropped.
  assert.ok(ask.includes("sessionStorage.setItem('vp-ask-open', JSON.stringify({ q, t: Date.now() }))"), '/ask must stash the open intent with a timestamp')
  assert.ok(!ask.includes('vp-open-ask'), '/ask must not dispatch the event itself (no listener exists yet)')
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(nav.includes("sessionStorage.getItem('vp-ask-open')"), 'BottomNav must consume the /ask handover on mount')
  assert.ok(nav.includes("sessionStorage.removeItem('vp-ask-open')"), 'the handover flag must be consumed once')
  assert.ok(nav.includes('HANDOFF_TTL_MS = 30000'), 'a stale handover flag must expire, not resurrect an old question')
  for (const alias of ['settings', 'profile', 'notifications']) {
    const page = read(`../app/${alias}/page.tsx`)
    assert.ok(page.includes("redirect('/account')"), `/${alias} must alias to /account`)
  }
})

test('the 404 offers search (R-50)', () => {
  const notFound = read('../app/not-found.tsx')
  assert.ok(notFound.includes('action="/search"'), 'the 404 must carry a search form')
  assert.ok(notFound.includes('name="q"'), 'the search form must submit q to /search')
  assert.ok(notFound.includes('<DigestCapture'), 'the B3 capture stays on the 404')
})
