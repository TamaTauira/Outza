import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// E2E-32: the board date picker must stay a MODAL popover. Non-modal, its
// portalled calendar left the board controls beneath it live for the whole
// time it was open — a click could reach an Add to Itinerary button instead
// of setting the date (verified on production: with the calendar open, a
// click on an uncovered board button added to the itinerary). The modal
// prop is what blocks pointer interaction with the page while the calendar
// is open; this pin keeps it on the date-picker Popover in
// components/home-client.tsx.

const source = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')

test('the board date-picker popover is modal', () => {
  assert.ok(
    source.includes('<Popover modal open={calOpen}'),
    'the date-picker Popover in home-client must keep the modal prop (E2E-32)',
  )
})
