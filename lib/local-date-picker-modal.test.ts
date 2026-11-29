import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The Local board date picker must stay a MODAL popover, for the same
// reason as the main board's (E2E-32, pinned in date-picker-modal.test.ts):
// non-modal, its portalled calendar leaves the board controls beneath it
// live while it is open, so a click can pass through to a board button
// instead of setting the date. The modal prop is what blocks pointer
// interaction with the page while the calendar is open; this pin keeps it
// on the date-picker Popover in app/local/local-browse.tsx.

const source = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')

test('the Local board date-picker popover is modal', () => {
  assert.ok(
    source.includes('<Popover modal open={calOpen}'),
    'the date-picker Popover in local-browse must keep the modal prop',
  )
})
