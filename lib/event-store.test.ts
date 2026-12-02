import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const store = readFileSync(new URL('./event-store.ts', import.meta.url), 'utf8')
const eventbrite = readFileSync(new URL('./sources/eventbrite.ts', import.meta.url), 'utf8')
const humanitix = readFileSync(new URL('./sources/humanitix.ts', import.meta.url), 'utf8')

test('a refused community save is logged with the row and the incoming source, never silent', () => {
  // The guard itself stays: a source refresh never overwrites a
  // community-owned row. What changed is that the refusal speaks — a
  // silent return made a stuck row look exactly like a listing the feed
  // had stopped sending.
  const guard = store.indexOf("existing.source === 'community' || existing.communityKey")
  assert.ok(guard >= 0, 'the community guard must stay in saveEvent')
  const block = store.slice(guard, guard + 900)
  assert.match(block, /console\.warn\(`\[event-store\] save refused: event \$\{existing\.id\} is community-owned/)
  assert.match(block, /incoming \$\{ev\.source\} save not applied/)
  assert.match(block, /return false/)
  // The cross-source fill path refuses community rows too, and logs it.
  assert.match(store, /console\.warn\(`\[event-store\] merge skipped: event \$\{id\} is community-owned/)
})

test('saveEvent declares multi-session saves to source identity resolution', () => {
  // Spans of a split multi-day run share one externalId. Unless the save
  // declares itself one session of many, identity resolution reads span 2
  // as a reschedule of span 1 and moves its row (see resolveSourceKeyHit).
  assert.match(store, /multiSession\?: boolean/)
  assert.match(store, /findEventIdBySourceKey\(\{ source: ev\.source, externalId, url: identityUrl, date: ev\.date, time, multiSession: ev\.multiSession \}\)/)
  assert.match(eventbrite, /multiSession: spans\.length > 1/)
  assert.match(humanitix, /multiSession: true/)
})

test('eventbrite retries a would-be multi-day split with the event page description', () => {
  // The /d/ feed's full_description is null for real events, so the split
  // input at ingest is the event page's text, fetched only when the feed
  // split yielded one span and the span could be a multi-day run.
  assert.match(eventbrite, /eventbriteDescriptionFromHtml/)
  assert.match(eventbrite, /spans\.length === 1 && eventbriteSpanMaySplit\(e\)/)
  assert.match(eventbrite, /eventbriteSessionSpans\(\{ \.\.\.e, full_description: full \}\)/)
})
