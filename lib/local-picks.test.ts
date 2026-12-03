import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { displayTitle } from './display-public.ts'
import { picksCardTitle, picksMetaLine, picksPhoto } from './local-picks.ts'

const browse = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')

// Ruthless audit v3, N2: the Local picks cards must follow the shared
// card rules — one title string, one fixed meta format, the board's
// image fallback — instead of shaping the listing their own way.

test('the picks meta line is fixed as "Suburb · Sat 5 Dec · 6:30am"', () => {
  // 2026-12-05 is a Saturday.
  assert.equal(picksMetaLine({ suburb: 'Glenbrook', date: '2026-12-05', time: '06:30' }), 'Glenbrook · Sat 5 Dec · 6:30am')
  assert.equal(picksMetaLine({ suburb: 'Balmain', date: '2026-12-06', time: '19:30' }), 'Balmain · Sun 6 Dec · 7:30pm')
  // No relative word ever: the day after any "today" still reads as
  // the plain short date, and a missing time or suburb just drops out.
  assert.equal(picksMetaLine({ suburb: 'Glenbrook', date: '2026-12-05', time: null }), 'Glenbrook · Sat 5 Dec')
  assert.equal(picksMetaLine({ suburb: '', date: '2026-12-05', time: '06:30' }), 'Sat 5 Dec · 6:30am')
  assert.ok(!picksMetaLine({ suburb: 'Glenbrook', date: '2026-12-05', time: '06:30' }).includes('Tomorrow'))
})

test('the picks title is the board row title string for the same record', () => {
  // BoardRow renders displayTitle(ev.title); the picks card must
  // render that same string, not the raw stored title.
  for (const raw of ['Run Club for Her - Trail Run', 'FREE monthly community MEDITATION', 'Trail Run | Some Source', '  Spaced   Out  ']) {
    assert.equal(picksCardTitle(raw), displayTitle(raw))
  }
})

test('the picks photo goes through the board card filter (cardPhoto)', () => {
  assert.equal(picksPhoto('https://example.org/poster.jpg'), 'https://example.org/poster.jpg')
  // Stock placeholder services are not a listing photo: they fall
  // back to the section holding image, as they do on the board card.
  assert.equal(picksPhoto('https://picsum.photos/seed/meditation/800/600'), null)
  assert.equal(picksPhoto(null), null)
  assert.equal(picksPhoto(''), null)
  assert.equal(picksPhoto('/local/relative.jpg'), null)
})

test('the picks card renders the shared shaping, never its own', () => {
  assert.match(browse, /picksCardTitle\(ev\.title\)/)
  assert.match(browse, /picksMetaLine\(ev\)/)
  assert.match(browse, /picksPhoto\(ev\.imageUrl\)/)
  // The eyebrow wraps instead of clipping mid-word: no truncate or
  // line-clamp on the picks eyebrow or meta lines.
  assert.match(browse, /break-words[^"]*">\{sectionByKey\(ev\.section\)\?\.short/)
  assert.ok(!/className="[^"]*truncate[^"]*">\{sectionByKey\(ev\.section\)/.test(browse), 'the picks eyebrow must not truncate')
})

test('Local carries the N9 explainer line under its headline, verbatim', () => {
  assert.ok(browse.includes('Listed by locals, not promoters — garage sales, fetes, markets and neighbourhood stuff that never makes the big board.'))
  assert.match(browse, /lede="Listed by locals, not promoters/)
})
