import assert from 'node:assert/strict'
import test from 'node:test'
import { inSample, sampleBucket, sampled, tallyByRule, tripwireTrips } from './sample'

test('sampling is deterministic for a decision id', () => {
  const id = 'cm1234567890abcdef'
  assert.equal(inSample(id), inSample(id))
  assert.equal(sampleBucket(id), sampleBucket(id))
  assert.ok(sampleBucket(id) >= 0 && sampleBucket(id) < 10_000)
})

test('sampling lands near five percent over many ids', () => {
  const ids = Array.from({ length: 20_000 }, (_, i) => `decision-${i}`)
  const hits = ids.filter((id) => inSample(id)).length
  const rate = hits / ids.length
  assert.ok(rate > 0.03 && rate < 0.07, `sample rate ${rate} is not near 0.05`)
  assert.equal(sampled(ids.map((id) => ({ id }))).length, hits)
})

test('the tripwire needs a real sample and a rate strictly over ten percent', () => {
  assert.equal(tripwireTrips({ sampled: 9, undone: 9 }), false)
  assert.equal(tripwireTrips({ sampled: 10, undone: 1 }), false)
  assert.equal(tripwireTrips({ sampled: 10, undone: 2 }), true)
  assert.equal(tripwireTrips({ sampled: 20, undone: 2 }), false)
  assert.equal(tripwireTrips({ sampled: 20, undone: 3 }), true)
  assert.equal(tripwireTrips({ sampled: 100, undone: 0 }), false)
})

test('tallies group sampled decisions by their rule and count undos', () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({
    id: `tally-${i}`,
    kind: i % 2 === 0 ? 'TIME_CONFLICT' : 'EVENT_CLAIM',
    undoneAt: i % 7 === 0 ? new Date() : null,
  }))
  const tallies = tallyByRule(rows)
  const totalSampled = [...tallies.values()].reduce((sum, t) => sum + t.sampled, 0)
  const expectedSampled = rows.filter((row) => inSample(row.id)).length
  assert.equal(totalSampled, expectedSampled)
  assert.ok(tallies.get('time_conflict'))
  assert.ok(tallies.get('claims'))
  // Bookkeeping kinds never tally.
  const bookkeeping = tallyByRule([{ id: 'x1', kind: 'OPS_TRIPWIRE', undoneAt: null }])
  assert.equal(bookkeeping.size, 0)
})
