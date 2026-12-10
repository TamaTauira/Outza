import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// P1-004 pins (owner pick, 2026-12-10): the Saved board's Add to
// collection control gains two more homes — the event page, in the same
// line as Plan and Share with Plan and Share reduced so all three fit
// (the owner's modification to Option A), and the peek, in its own row
// under the action row. Saved List-mode rows stay without it (Option B
// was not picked) and the Board card usage is unchanged.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the shared control takes an optional fill and className; the default render is the Board pill', () => {
  const panel = read('../components/collections-panel.tsx')
  assert.ok(panel.includes('export function AddToCollection({ event, className, fill = false }'), 'AddToCollection accepts className and fill')
  assert.ok(panel.includes("fill && 'w-full'"), 'fill stretches the pill to its cell')
  assert.ok(panel.includes("fill && 'min-w-0 flex-1'"), 'fill lets the select shrink inside the pill instead of overflowing it')
  assert.ok(panel.includes('<option value="">Add to collection</option>'), 'the prompt label is unchanged')
})

test('the Saved board keeps its one unchanged usage, and List rows gain nothing', () => {
  const board = read('../components/saved-board.tsx')
  assert.equal(board.split('<AddToCollection').length - 1, 1, 'exactly one AddToCollection render on the Saved board')
  assert.ok(board.includes('<AddToCollection event={collectionEventFrom(ev)} />'), 'the Board usage passes no fill or className — byte-identical to before')
})

test('the event page line is Plan, Share, Add to collection — Plan and Share reduced (owner modification)', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.equal(page.split('<AddToCollection').length - 1, 1, 'exactly one AddToCollection render on the event page')
  const rowAt = page.indexOf('<div className="flex gap-2">')
  assert.ok(rowAt > 0, 'the owner line is a flex row')
  const row = page.slice(rowAt, page.indexOf('</div>', rowAt))
  const planAt = row.indexOf('<AddToPlanButton')
  const shareAt = row.indexOf('label="Share"')
  const collectionAt = row.indexOf('<AddToCollection')
  assert.ok(planAt >= 0 && shareAt > planAt && collectionAt > shareAt, 'the order in the line is Plan, Share, Add to collection')
  assert.ok(row.includes('className="w-12 shrink-0"'), 'Plan is reduced to w-12 so the three fit')
  assert.equal(row.split('w-12 shrink-0').length - 1, 2, 'Plan and Share are both reduced — neither keeps its old half-card width')
  assert.ok(row.includes('fill className="min-w-0 flex-1"'), 'the collection pill fills the rest of the line')
  const desktopRow = page.slice(page.indexOf('hidden gap-2 lg:grid lg:grid-cols-2'), page.indexOf('<div className="flex gap-2">'))
  assert.ok(desktopRow.includes('<SaveButton') && desktopRow.includes('<ItineraryButton'), 'Save and Itinerary keep their own desktop line above it')
})

test('the peek carries the control in its own row under the action row, live events only', () => {
  const peek = read('../components/event-peek.tsx')
  assert.equal(peek.split('<AddToCollection').length - 1, 1, 'exactly one AddToCollection render in the peek')
  const footerAt = peek.indexOf('shrink-0 space-y-2 border-t border-border')
  const rowAt = peek.indexOf('eventActionRowClass(ended)', footerAt)
  const collectionAt = peek.indexOf('<AddToCollection', footerAt)
  assert.ok(footerAt > 0 && rowAt > footerAt && collectionAt > rowAt, 'the control sits in the pinned footer, below the action row')
  assert.ok(peek.slice(collectionAt - 400, collectionAt).includes('{!ended &&'), 'the peek collection row is live-events only, like Plan beside it')
  assert.ok(peek.includes('imageUrl: event.imageUrl'), 'the peek files the event with its image, like the Board does — a peek-filed event can be a collection cover')
})
