import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardPagesToLoad, boardTopUpAppendFailed, boardTopUpTarget, BOARD_FULL_LOAD_PAGE_CAP, isBoardPage, isListPage, listDepthToLoad, shouldFinishPreserve, shouldFinishRestore, PRESERVE_HOLD_WAIT_MS, PRESERVE_MIN_MS, PRESERVE_REACHED_MS, PRESERVE_STABLE_MS, PRESERVE_TIMEOUT_MS, SCROLL_MIN_MS, SCROLL_REACHED_MS, SCROLL_STABLE_MS, SCROLL_TIMEOUT_MS } from './scroll-restore'

const ready = {
  target: 1800,
  maxScroll: 2400,
  sinceHeightChange: SCROLL_STABLE_MS,
  sinceReached: SCROLL_REACHED_MS,
  holds: 0,
  elapsed: SCROLL_MIN_MS,
  fontsReady: true,
}

test('a short loading list does not count as restored', () => {
  assert.equal(shouldFinishRestore({ ...ready, maxScroll: 400 }), 'wait')
})

test('an open hold, unread fonts, or the first paint keeps waiting', () => {
  assert.equal(shouldFinishRestore({ ...ready, holds: 1 }), 'wait')
  assert.equal(shouldFinishRestore({ ...ready, fontsReady: false }), 'wait')
  assert.equal(shouldFinishRestore({ ...ready, elapsed: SCROLL_MIN_MS - 1 }), 'wait')
})

test('a tall, quiet page finishes and a long wait gives up without pretending it arrived', () => {
  assert.equal(shouldFinishRestore(ready), 'done')
  assert.equal(shouldFinishRestore({ ...ready, maxScroll: 400, elapsed: SCROLL_TIMEOUT_MS }), 'timeout')
})

test('paged lists reload the pages that were open, and stop at the last page', () => {
  assert.equal(listDepthToLoad(3, 5), 3)
  assert.equal(listDepthToLoad(9, 2), 2)
  assert.equal(listDepthToLoad(null, 4), 1)
  assert.equal(listDepthToLoad(40, 40), 8)
})

test('a windowed single-day board loads every page, so a time window counts its whole set', () => {
  // The landing 'now' window and the Today preset read the same day; with
  // only page 1 held, the windowed count understated it (297 vs 416).
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 2, spanning: false, windowed: true }), 2)
  assert.equal(boardPagesToLoad({ saved: null, totalPages: 3, spanning: false, windowed: true }), 3)
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 1, spanning: false, windowed: true }), 1)
})

test('the windowed full load stops at the page ceiling', () => {
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 40, spanning: false, windowed: true }), BOARD_FULL_LOAD_PAGE_CAP)
  assert.equal(boardPagesToLoad({ saved: null, totalPages: 0, spanning: false, windowed: true }), 1)
})

test('an unwindowed single-day board keeps the restoration depth and pages on demand', () => {
  // The 'all' board states a server-derived count, so loading every page
  // up front would buy nothing.
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 4, spanning: false, windowed: false }), 1)
  assert.equal(boardPagesToLoad({ saved: 3, totalPages: 5, spanning: false, windowed: false }), 3)
  assert.equal(boardPagesToLoad({ saved: 40, totalPages: 40, spanning: false, windowed: false }), 8)
})

test('spanning spans keep the restoration depth', () => {
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 4, spanning: true, windowed: true }), 1)
  assert.equal(boardPagesToLoad({ saved: 3, totalPages: 5, spanning: true, windowed: false }), 3)
  assert.equal(boardPagesToLoad({ saved: null, totalPages: 0, spanning: false, windowed: false }), 1)
})

test('a preview is not a load exemption: the decision takes no preview input', () => {
  // The homepage's collapsed board (previewLimit set) publishes the same
  // windowed count line as the open board. While the load decision
  // treated a preview as a slice, the landing headline settled on page
  // 1's partial sum (296) against the open board's full-set count (373).
  // previewLimit caps the rows rendered, never the pages loaded, so the
  // calls EventList makes are identical whether the board is collapsed
  // or open — the windowed cases above are the collapsed board's too.
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 4, spanning: false, windowed: true }), 4)
  assert.equal(boardPagesToLoad({ saved: 1, totalPages: 4, spanning: false, windowed: false }), 1)
})

test('a board that turns windowed after an unwindowed load owes the rest of its pages', () => {
  // Today (pinned 'all') depth-loads page 1 of a big day; Tonight
  // (pinned 'evening') reads the same query as windowed without
  // re-running the load, so the top-up target is the whole set.
  assert.equal(boardTopUpTarget({ heldPages: 1, totalPages: 2, spanning: false, windowed: true }), 2)
  assert.equal(boardTopUpTarget({ heldPages: 3, totalPages: 5, spanning: false, windowed: true }), 5)
  // The first load's ceiling bounds the top-up too.
  assert.equal(boardTopUpTarget({ heldPages: 1, totalPages: 40, spanning: false, windowed: true }), BOARD_FULL_LOAD_PAGE_CAP)
})

test('a settled board owes nothing: the target never passes the held depth for unwindowed or spanning boards', () => {
  assert.equal(boardTopUpTarget({ heldPages: 1, totalPages: 4, spanning: false, windowed: false }), 1)
  assert.equal(boardTopUpTarget({ heldPages: 3, totalPages: 5, spanning: false, windowed: false }), 3)
  assert.equal(boardTopUpTarget({ heldPages: 1, totalPages: 4, spanning: true, windowed: true }), 1)
  // And a windowed board that reached its target reads it back, so a
  // completed top-up cannot re-fire.
  assert.equal(boardTopUpTarget({ heldPages: 2, totalPages: 2, spanning: false, windowed: true }), 2)
  assert.equal(boardTopUpTarget({ heldPages: BOARD_FULL_LOAD_PAGE_CAP, totalPages: 40, spanning: false, windowed: true }), BOARD_FULL_LOAD_PAGE_CAP)
})

test('a genuinely failed top-up append consumes the attempt; a superseded or abandoned one does not', () => {
  // The append ran under seqBefore + 1 (fetchSpan increments the
  // sequence on entry) and no newer fetch started while it was in
  // flight: the endpoint itself failed (an HTTP error, unparseable
  // JSON, a dropped connection), so the query's one attempt is spent
  // and the top-up effect must not re-fire it at round-trip rate.
  assert.equal(boardTopUpAppendFailed({ seqBefore: 2, seqNow: 3, stillCurrent: true }), true)
  // A newer fetch started while the append was in flight (Show More,
  // a retry, a fresh load), or a load cleanup bumped the sequence:
  // fetchSpan nulled the append as superseded, which is not a failure
  // and must not consume the attempt.
  assert.equal(boardTopUpAppendFailed({ seqBefore: 2, seqNow: 4, stillCurrent: true }), false)
  assert.equal(boardTopUpAppendFailed({ seqBefore: 2, seqNow: 9, stillCurrent: true }), false)
  // The query moved on or the board stopped being windowed while the
  // append was in flight: the loop was abandoned, not failed.
  assert.equal(boardTopUpAppendFailed({ seqBefore: 2, seqNow: 3, stillCurrent: false }), false)
  assert.equal(boardTopUpAppendFailed({ seqBefore: 2, seqNow: 4, stillCurrent: false }), false)
})

test('board, local, saved, itinerary and city landings are lists; an event page is not', () => {
  assert.equal(isListPage('/'), true)
  assert.equal(isListPage('/?city=Sydney'), true)
  assert.equal(isListPage('/saved'), true)
  assert.equal(isListPage('/local'), true)
  assert.equal(isListPage('/local?tab=browse'), true)
  assert.equal(isListPage('/itinerary'), true)
  assert.equal(isListPage('/sydney/events'), true)
  assert.equal(isListPage('/melbourne/tonight'), true)
  assert.equal(isListPage('/guides/live-music'), true)
  assert.equal(isListPage('/events/jazz-night-abc'), false)
  assert.equal(isListPage('/login'), false)
  assert.equal(isListPage('/venues/abc'), false)
})

test('board pages are the home board and city boards only', () => {
  assert.equal(isBoardPage('/'), true)
  assert.equal(isBoardPage('/?city=Melbourne'), true)
  assert.equal(isBoardPage('/sydney'), true)
  assert.equal(isBoardPage('/sydney/events'), true)
  assert.equal(isBoardPage('/sydney/tonight'), true)
  assert.equal(isBoardPage('/gold-coast'), true)
  assert.equal(isBoardPage('/saved'), false)
  assert.equal(isBoardPage('/map'), false)
  assert.equal(isBoardPage('/local'), false)
  assert.equal(isBoardPage('/itinerary'), false)
  assert.equal(isBoardPage('/together'), false)
  assert.equal(isBoardPage('/events/some-event'), false)
  assert.equal(isBoardPage('/account'), false)
})

test('a filter commit keeps the position once the page is tall enough and quiet', () => {
  const base = { target: 2000, maxScroll: 2900, sinceHeightChange: PRESERVE_STABLE_MS, sinceReached: PRESERVE_REACHED_MS, holds: 0, elapsed: 900 }
  assert.equal(shouldFinishPreserve(base), 'done')
  assert.equal(shouldFinishPreserve({ ...base, sinceHeightChange: PRESERVE_STABLE_MS - 1 }), 'wait')
  assert.equal(shouldFinishPreserve({ ...base, elapsed: PRESERVE_MIN_MS - 1 }), 'wait')
  assert.equal(shouldFinishPreserve({ ...base, sinceReached: PRESERVE_REACHED_MS - 1 }), 'wait')
})

test('a commit whose results no longer reach the position falls back once the page settles', () => {
  const base = { target: 2000, maxScroll: 700, sinceHeightChange: PRESERVE_STABLE_MS, sinceReached: 0, holds: 0, elapsed: 900 }
  assert.equal(shouldFinishPreserve(base), 'fallback')
  // Still re-laying out: never fall back mid-flight.
  assert.equal(shouldFinishPreserve({ ...base, sinceHeightChange: 100 }), 'wait')
  // A page that never settles still resolves by the timeout.
  assert.equal(shouldFinishPreserve({ ...base, sinceHeightChange: 0, elapsed: PRESERVE_TIMEOUT_MS }), 'fallback')
  assert.equal(shouldFinishPreserve({ target: 2000, maxScroll: 2900, sinceHeightChange: 0, sinceReached: 0, holds: 0, elapsed: PRESERVE_TIMEOUT_MS }), 'done')
})

test('a commit whose fetch is still out never settles on the skeleton page', () => {
  // The production numbers for Local's collapse: the skeleton page is
  // still tall enough to "reach" the position (maxScroll 2218 >= the
  // 2000 target) and perfectly quiet — but the fetch's load hold says
  // the real feed has not landed, so the loop must keep waiting.
  const skeleton = { target: 2000, maxScroll: 2218, sinceHeightChange: PRESERVE_STABLE_MS, sinceReached: PRESERVE_REACHED_MS, holds: 1, elapsed: 900 }
  assert.equal(shouldFinishPreserve(skeleton), 'wait')
  assert.equal(shouldFinishPreserve({ ...skeleton, elapsed: PRESERVE_HOLD_WAIT_MS - 1 }), 'wait')
  // Past the bounded hold wait the verdict resolves by where the page is.
  assert.equal(shouldFinishPreserve({ ...skeleton, elapsed: PRESERVE_HOLD_WAIT_MS }), 'done')
  assert.equal(shouldFinishPreserve({ ...skeleton, maxScroll: 700, elapsed: PRESERVE_HOLD_WAIT_MS }), 'fallback')
  // The hold released onto short results: the fallback fires, not a clamp.
  assert.equal(shouldFinishPreserve({ target: 2000, maxScroll: 700, sinceHeightChange: PRESERVE_STABLE_MS, sinceReached: 0, holds: 0, elapsed: 5200 }), 'fallback')
})
