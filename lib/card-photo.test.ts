import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardPhoto } from './card-photo.ts'

// Audit v4 N10: a card photo from a known stock / placeholder source
// is not the listing's picture — the gate returns null and the card
// renders the category holding image instead. The set matches the
// Local ingest gate (STOCK in lib/local-images.ts).

test('cardPhoto rejects every known stock / placeholder source', () => {
  assert.equal(cardPhoto('https://picsum.photos/seed/meditation/800/600'), null)
  assert.equal(cardPhoto('https://placehold.co/800x600/png'), null)
  assert.equal(cardPhoto('https://via.placeholder.com/800x600'), null)
  assert.equal(cardPhoto('https://source.unsplash.com/random/800x600'), null)
  assert.equal(cardPhoto('https://cdn.example.com/placeholders/generic.jpg'), null)
})

test('cardPhoto keeps a genuine listing photo and drops non-photos', () => {
  assert.equal(
    cardPhoto('https://images.humanitix.com/i/sulQXjG8RyQBiqFoSutB@original'),
    'https://images.humanitix.com/i/sulQXjG8RyQBiqFoSutB@original',
    'an organiser upload on a real event host is kept — generic-looking content is not detectable from a URL and is not judged',
  )
  assert.equal(cardPhoto(null), null)
  assert.equal(cardPhoto(''), null)
  assert.equal(cardPhoto('/local-tiles/markets.webp'), null, 'a site-relative holding tile is not a listing photo')
})
