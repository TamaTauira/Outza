import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isServiceListing, serviceRank } from './service-listing'

// The audit's own evidence (ruthless audit v2, C8) and the live families
// probed 2026-12-03: these titles are desks, lending services and
// governance meetings, and the quality floor demotes every one of them.
const SERVICE_TITLES = [
  'Justice of the Peace (JP) - Penrith City Library - Thursday 3 December 2026',
  'Justice of the Peace service at Concord Library',
  'Justice of the Peace Semaphore Library',
  'JP Service - Document Signing and Witnessing',
  'Building Belonging Together: Community Gathering & AGM',
  'Annual General Meeting - Strata Plan 4521',
  'A.G.M. and Committee Elections',
  'Hall Committee Meeting',
  'Body Corporate Meeting - Owners Corporation 88',
  'Thermal Camera Hire',
  'Jewellers Bench Hire at CLAW Creative (December)',
  'Room Hire - Community Hall',
  'Party Hire Sydney - Tables, Chairs and Marquees',
  'Borrow a Thermal Camera',
  'Tool Library - Marrickville',
  'Library of Things - Equipment Loans',
  'Tax Help at the Library',
  'Tech Help for Seniors',
  'One-on-One Tech Support Sessions',
  'Council Service Desk - Document Witnessing',
]

test('service desks, lending services and governance meetings are service listings', () => {
  for (const title of SERVICE_TITLES) {
    assert.equal(isServiceListing(title), true, title)
    assert.equal(serviceRank(title), 1, title)
  }
})

// The false-positive corpus: genuine events whose titles borrow the
// service families' words. None of them may be demoted.
const EVENT_TITLES = [
  'JP Saxe - Live in Concert',
  'An Evening with JP Cooper',
  'Justice: Live in Concert',
  'The Board Meeting - Board Game Night',
  'Fan Club General Meeting & Listening Party',
  'Book Signing with Jane Doe',
  'Wedding Band for Hire - Live Showcase',
  'Hall Hire & Trivia Night',
  'Bike Hire & Guided Ride',
  'Borrow a Dog - Puppy Social',
  'Borrow-a-Dog Playdate in the Park',
  'The Annual General Meeting - A New Play',
  'Sassy Sip and Paint with a Drag Queen in Surry Hills',
  'Collage making at Waverley Library',
  'DMA\'S',
  'Curtains Jazz Festival',
  'Chuck Trailer\'s Presents Halfpipe Anthems Unplugged',
  'Staying Connected When Emotions Run High',
]

test('genuine events that borrow service words are not service listings', () => {
  for (const title of EVENT_TITLES) {
    assert.equal(isServiceListing(title), false, title)
    assert.equal(serviceRank(title), 0, title)
  }
})

test('blank titles are never service listings', () => {
  assert.equal(isServiceListing(''), false)
  assert.equal(isServiceListing(null), false)
  assert.equal(isServiceListing(undefined), false)
})
