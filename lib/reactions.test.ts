import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REACTION_HOUR_CAP, REACTION_KINDS, REACTION_STRIP_THRESHOLD, isReactionKind, reactionRateLimited, reactionStripVisible, reactionTarget, reactionTotal, reactionWrite } from './reactions'

test('each kind is accepted once and unknown kinds are rejected', () => {
  assert.deepEqual([...REACTION_KINDS], ['HOT', 'LOVE', 'INTERESTED', 'EXCITED', 'GOING'])
  assert.equal(isReactionKind('HOT'), true)
  assert.equal(isReactionKind('STAR'), false)
})

test('a reaction turns on, off, or stays put', () => {
  assert.equal(reactionWrite({ active: false, turnOn: true }), 'add')
  assert.equal(reactionWrite({ active: true, turnOn: false }), 'remove')
  assert.equal(reactionWrite({ active: true, turnOn: true }), 'unchanged')
  assert.equal(reactionWrite({ active: false, turnOn: false }), 'unchanged')
})

test('reaction writes are capped per hour', () => {
  assert.equal(reactionRateLimited(REACTION_HOUR_CAP - 1), false)
  assert.equal(reactionRateLimited(REACTION_HOUR_CAP), true)
})

test('the vibe strip stays hidden until ten reactions land', () => {
  assert.equal(REACTION_STRIP_THRESHOLD, 10)
  assert.equal(reactionStripVisible(0), false)
  assert.equal(reactionStripVisible(REACTION_STRIP_THRESHOLD - 1), false)
  assert.equal(reactionStripVisible(REACTION_STRIP_THRESHOLD), true)
  assert.equal(reactionStripVisible(REACTION_STRIP_THRESHOLD + 1), true)
})

test('a reaction total is every kind added together', () => {
  assert.equal(reactionTotal({ HOT: 0, LOVE: 0, INTERESTED: 0, EXCITED: 0, GOING: 0 }), 0)
  assert.equal(reactionTotal({ HOT: 4, LOVE: 3, INTERESTED: 2, EXCITED: 1, GOING: 0 }), 10)
  assert.equal(reactionTotal({ HOT: 0, LOVE: 0, INTERESTED: 0, EXCITED: 0, GOING: 9 }), 9)
})

test('a local save id targets the listing itself, whatever the date', () => {
  assert.deepEqual(reactionTarget('local-cmk123abc-2026-11-28'), { type: 'local', listingId: 'cmk123abc' })
  assert.deepEqual(reactionTarget('local-cmk123abc-2027-01-03'), { type: 'local', listingId: 'cmk123abc' })
})

test('a plain event id targets the event itself', () => {
  assert.deepEqual(reactionTarget('cmk123abc'), { type: 'event', eventId: 'cmk123abc' })
})

test('a malformed local-looking id stays an event id, where it misses', () => {
  assert.deepEqual(reactionTarget('local-cmk123abc-28-11-2026'), { type: 'event', eventId: 'local-cmk123abc-28-11-2026' })
  assert.deepEqual(reactionTarget('local--2026-11-28'), { type: 'event', eventId: 'local--2026-11-28' })
})
