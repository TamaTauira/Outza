import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// E2E-31: the hero "Date night" quick chip used to write date state as a
// side effect of picking categories — it reset the chosen day to today,
// pinned the evening time window and cleared the custom date range. A
// shopper who had picked "This weekend" and tapped the chip landed back
// on Tonight with four category chips lit and no way to tell the date had
// moved. The chip is a category shortcut like its siblings (Live music,
// Family): it may set its category bundle and nothing else. These pins
// hold that line in components/home-client.tsx.

const source = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')

const chipStart = source.indexOf("{ label: 'Date night'")
const chipEnd = chipStart >= 0 ? source.indexOf(' },', chipStart) : -1
const chip = chipStart >= 0 && chipEnd > chipStart ? source.slice(chipStart, chipEnd) : ''

test('the Date night hero chip exists', () => {
  assert.ok(chipStart >= 0, 'home-client must keep the Date night hero chip')
  assert.ok(chip.length > 0, 'the Date night chip entry must be readable')
})

test('Date night applies only its category bundle', () => {
  assert.ok(
    chip.includes("withCategories(f, ['Food & Drink', 'Music', 'Arts & Culture', 'Nightlife'])"),
    'Date night must set its four categories through withCategories',
  )
  assert.ok(!chip.includes('setDay('), 'Date night must not move the selected day')
  assert.ok(!chip.includes('pinWindow('), 'Date night must not pin a time window')
  assert.ok(!chip.includes('setTimeWindow('), 'Date night must not change the time window')
  assert.ok(!chip.includes('dateFrom'), 'Date night must not clear the custom date range')
  assert.ok(!chip.includes('dateTo'), 'Date night must not clear the custom date range')
  assert.ok(!chip.includes('applyPlan('), 'Date night must not apply a date plan (applyPlan rewrites the day, window and range)')
  assert.ok(!chip.includes('update('), 'Date night must not write through the generic filter updater')
})
