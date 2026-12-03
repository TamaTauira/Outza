import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Ask-city fault (found in P5's landing, 2026-12-04): the Ask sheet
// searched Sydney on every open because bottom-nav's pageCity() scraped
// a native select[aria-label="Choose a city"] that no longer exists —
// the picker is a button listbox — so the scrape always missed and the
// fallback always won, on mobile and desktop alike, whatever city the
// board was showing. The sheet's city now resolves from the same stored
// inputs the board itself resolves from (lib/city-pref), the way the
// board's hero search already does (resolveSearchCity in home-client).

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('bottom-nav never scrapes the DOM for the Ask city', () => {
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(!nav.includes("querySelector('select[aria-label"), 'the dead native-select scrape must not return')
  assert.ok(!nav.includes("document.querySelector('select"), 'no DOM scraping for a city control')
})

test('the Ask city resolves through the board\u2019s own city resolution', () => {
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(
    nav.includes("from '@/lib/city-pref'"),
    'bottom-nav must import the shared city resolution',
  )
  assert.ok(nav.includes('resolveBoardCity({'), 'pageCity must run resolveBoardCity')
  assert.ok(nav.includes('guestCity: readCity()'), 'the device pick is an input, as on the board')
  assert.ok(nav.includes('userCity: userId ? readUserCity(userId) : null'), 'the signed-in pick is an input, as on the board')
  assert.ok(
    nav.includes("urlCity: new URLSearchParams(window.location.search).get('city')"),
    'a city named in the URL wins, as on the board',
  )
})

test('every Ask open path routes through the resolver', () => {
  const nav = read('../components/bottom-nav.tsx')
  const opens = nav.match(/setAskCity\(pageCity\(userIdRef\.current\)\)/g) ?? []
  assert.equal(opens.length, 3, 'the nav button, the vp-open-ask event and the /ask handover all resolve the city the same way')
  assert.ok(
    nav.includes('useEffect(() => { userIdRef.current = userId }, [userId])'),
    'the mount/event handlers read the current user id through the synced ref',
  )
})

test('the /ask handover waits for the session to settle before consuming', () => {
  const nav = read('../components/bottom-nav.tsx')
  assert.ok(
    nav.includes("if (status === 'loading' || handoverConsumed.current) return"),
    'a cold-load handover must not resolve as a guest before the session lands (red D2)',
  )
  assert.ok(nav.includes('}, [status])'), 'the handover effect re-runs when the session settles')
})

test('a city pick on Local writes both stores, like the board\u2019s picker', () => {
  const local = read('../app/local/local-client.tsx')
  assert.ok(local.includes('writeCity(c)'), 'the device write stays \u2014 guest picks depend on it')
  assert.ok(
    local.includes('writeUserCity((session?.user as { id?: string } | undefined)?.id ?? null, c)'),
    'Local\u2019s setCity must write the per-user pick too, or the older per-user pick outranks the new device pick in the shared resolution (red D1)',
  )
})

test('Local\u2019s home-city resolution writes its result back, like the board\u2019s', () => {
  const local = read('../app/local/local-client.tsx')
  assert.ok(
    local.includes('if (j !== null) writeUserCity(userId, next)'),
    'the home-city branch must persist its result to the per-user store \u2014 gated on the /api/me read having succeeded, so a failed read never cements the default as a pick (red D1-R / D1-R2)',
  )
})

test('the user-id ref syncs before the handover effect that reads it', () => {
  const nav = read('../components/bottom-nav.tsx')
  const sync = nav.indexOf('userIdRef.current = userId')
  const handover = nav.indexOf('handoverConsumed')
  assert.ok(sync >= 0 && handover > sync, 'on the settling commit the ref must update before the handover consumes (red D2)')
})
