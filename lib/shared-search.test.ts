import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  ASK_EXAMPLE_PROMPTS,
  clearRecentAsks,
  nextRecentAsks,
  parseRecentAsks,
  readRecentAsks,
  readSharedSearch,
  recordRecentAsk,
  RECENT_ASKS_KEY,
  SHARED_SEARCH_KEY,
  writeSharedSearch,
} from './shared-search.ts'

// Audit v3 H3: ONE search state shared across the hero vibe box, the
// board keyword search and the Ask sheet — the three doors are one room.
// A query typed in any door is carried into the Ask sheet verbatim, the
// sheet leads with three tappable example prompts plus the person's
// recent asks, and /ask deep-links to the open sheet.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
    map,
  }
}

test('the shared query round-trips verbatim, spaces and all', () => {
  const storage = fakeStorage()
  writeSharedSearch('cheap live music this Saturday night near Newtown', storage)
  assert.equal(storage.map.get(SHARED_SEARCH_KEY), 'cheap live music this Saturday night near Newtown')
  assert.equal(readSharedSearch(storage), 'cheap live music this Saturday night near Newtown')
  writeSharedSearch('', storage)
  assert.equal(readSharedSearch(storage), '')
  assert.equal(storage.map.has(SHARED_SEARCH_KEY), false, 'clearing a door clears the shared state')
})

test('recent asks: newest first, de-duplicated, capped, short queries ignored', () => {
  assert.deepEqual(nextRecentAsks([], 'jazz on Friday'), ['jazz on Friday'])
  assert.deepEqual(nextRecentAsks(['Jazz on Friday', 'comedy'], 'jazz on friday'), ['jazz on friday', 'comedy'])
  assert.deepEqual(nextRecentAsks(['a ask', 'b ask', 'c ask', 'd ask', 'e ask'], 'new ask'), ['new ask', 'a ask', 'b ask', 'c ask', 'd ask'])
  assert.deepEqual(nextRecentAsks(['kept ask'], 'x'), ['kept ask'], 'a one-character query is not an ask')
  assert.deepEqual(nextRecentAsks([], '  padded ask  '), ['padded ask'], 'recents store the trimmed ask')
})

test('recent asks persist through the storage round-trip and tolerate junk', () => {
  const storage = fakeStorage()
  recordRecentAsk('comedy under $40', storage)
  recordRecentAsk('family sunday', storage)
  assert.deepEqual(readRecentAsks(storage), ['family sunday', 'comedy under $40'])
  assert.deepEqual(parseRecentAsks(storage.map.get(RECENT_ASKS_KEY) ?? null), ['family sunday', 'comedy under $40'])
  assert.deepEqual(parseRecentAsks('not json'), [])
  assert.deepEqual(parseRecentAsks('{"nope":1}'), [])
  assert.deepEqual(parseRecentAsks('[1, "ok ask", ""]'), ['ok ask'])
})

test('the sheet leads with exactly three example prompts', () => {
  assert.equal(ASK_EXAMPLE_PROMPTS.length, 3)
  assert.ok(ASK_EXAMPLE_PROMPTS.every((p) => p.trim().length >= 2))
})

test('Ask tap opens the sheet state, carrying the shared query', () => {
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(nav.includes('const openAsk = () => {'), 'the nav Ask button keeps its open handler')
  assert.ok(nav.includes('const carried = readSharedSearch()'), 'opening Ask reads the shared search state')
  assert.ok(nav.includes('fillOnly: true'), 'a carried query fills the sheet input without auto-submitting')
  assert.ok(nav.includes('setAskOpen(true)'), 'the handler opens the sheet')
  const ask = read('../components/ask-sheet.tsx')
  assert.ok(ask.includes('sharedSearch'), 'the sheet bar opts into the shared state')
  assert.ok(ask.includes('sheetMode'), 'the sheet bar renders in sheet mode (examples + recents)')
})

test('hero box and board search write the one shared state', () => {
  const home = read('../components/home-client.tsx')
  assert.ok(home.includes('hideFilters goToPage sharedSearch'), 'the hero AiSearchBar opts into the shared state')
  const bar = read('../components/filter-bar.tsx')
  assert.ok(bar.includes('writeSharedSearch(value); onSearch(value)'), 'the shared FilterBar (Discover + Local board search) writes every keystroke to the shared state')
  assert.ok(bar.includes("writeSharedSearch(''); onClear()"), 'clearing the board search clears the shared state')
  const ai = read('../components/ai-search-bar.tsx')
  assert.ok(ai.includes('if (sharedSearch) writeSharedSearch(value)'), 'typing in a shared door mirrors to the store')
  assert.ok(ai.includes('SHARED_SEARCH_EVENT'), 'a shared door follows changes made in the other doors')
  assert.ok(ai.includes('readSharedSearch()'), 'a shared door mounts with the shared query already in it')
})

test('the sheet shows three example prompts, recent asks, and in-sheet results with the fidelity line', () => {
  const ai = read('../components/ai-search-bar.tsx')
  assert.ok(ai.includes('ASK_EXAMPLE_PROMPTS.map'), 'sheet mode renders the three example prompts')
  assert.ok(ai.includes('Recent asks'), 'sheet mode renders recent asks when there are any')
  assert.ok(ai.includes('recordRecentAsk(text)'), 'submitting in the sheet records the ask')
  assert.ok(ai.includes('if (queryRequest.fillOnly) return'), 'a carried query fills verbatim and waits for the person to submit')
  assert.ok(ai.includes('fidelityLine({'), 'the P5 fidelity line still renders with the in-sheet answer list')
  assert.ok(ai.includes('vp-ask-results'), 'results still render in the sheet as the answer list')
})

test('/ask deep-links to the open sheet state', () => {
  const page = read('../app/ask/page.tsx')
  assert.ok(page.includes("window.sessionStorage.setItem('vp-ask-open'"), '/ask still hands its open intent over')
  assert.ok(page.includes("router.replace('/')"), '/ask still lands on Explore where the nav owns the sheet')
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(nav.includes("window.sessionStorage.getItem('vp-ask-open')"), 'the nav consumes the /ask handover and opens the sheet')
})

test('the Ask sheet opens at at least 70% of the viewport', () => {
  const css = read('../components/bottom-nav.css')
  assert.ok(css.includes('min-height: min(70dvh, 40rem);'), 'the Ask sheet carries the 70dvh floor')
  assert.ok(css.includes('min-height: 0;'), 'the fold-stack half-screen sheet is exempt from the floor')
})

test('clearRecentAsks forgets the device recents (account-owner change)', () => {
  const storage = fakeStorage()
  recordRecentAsk('someone elses ask', storage)
  assert.equal(readRecentAsks(storage).length, 1)
  clearRecentAsks(storage)
  assert.deepEqual(readRecentAsks(storage), [])
  assert.equal(storage.map.has(RECENT_ASKS_KEY), false)
})

test('clear -> reopen: the sheet reflects the current store, including nothing (red fix 1)', () => {
  const nav = read('../components/bottom-nav.tsx')
  // The request is cleared when the sheet closes, so it cannot replay.
  assert.ok(nav.includes('if (!open) setAskRequest(null)'), 'closing the sheet must clear askRequest')
  // And every open door sets an explicit request — a fill, or null when
  // there is nothing to carry — never leaving a previous request in place.
  assert.equal(nav.split('else setAskRequest(null)').length - 1, 3, 'all three doors (nav tap, vp-open-ask, /ask handover) set an explicit empty request when nothing is carried')
})

test('every clear path clears the shared store (red fix 2)', () => {
  const home = read('../components/home-client.tsx')
  assert.ok(home.includes("writeSharedSearch('');"), "Discover's account-owner reset must clear the shared store, not just the board search")
  assert.ok(home.includes('clearRecentAsks();'), "Discover's account-owner reset must also forget the device recent asks")
  const local = read('../app/local/local-browse.tsx')
  const clearStart = local.indexOf('const clearQuery')
  assert.ok(clearStart >= 0, 'Local must keep its clearQuery')
  assert.ok(local.slice(clearStart, clearStart + 200).includes("writeSharedSearch('')"), "Local's clearQuery (the SearchEmpty path) must clear the shared store itself, not rely on the FilterBar wrapper")
})

test('the carried text is verbatim: only the emptiness test trims (red fix 3)', () => {
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(!nav.includes('readSharedSearch().trim()'), 'no door may trim the carried text')
  assert.equal(nav.split('const carried = readSharedSearch()').length - 1, 3, 'all three doors read the store value untrimmed')
  assert.ok(nav.includes('if (carried.trim())'), 'the emptiness test is the only trim')
})
