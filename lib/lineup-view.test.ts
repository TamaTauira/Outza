import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browseViewStorageKey, initialBrowseView, lineupView } from './lineup-view'
import { cardPhoto } from './card-photo'

test('the line-up opens on List, and an explicit Board or Map choice comes back', () => {
  assert.equal(lineupView(null), 'list')
  assert.equal(lineupView(''), 'list')
  assert.equal(lineupView('list'), 'list')
  assert.equal(lineupView('map'), 'map')
  assert.equal(lineupView('board'), 'board')
  assert.equal(lineupView('saved'), 'list')
})

test('view persistence is scoped per surface, and Local always lands on List (audit v3 N5)', () => {
  // Discover keeps the original storage key; Local's key is its own,
  // so the two surfaces can never read or overwrite each other's view.
  assert.equal(browseViewStorageKey('discover'), 'vp-results-view')
  assert.equal(browseViewStorageKey('local'), 'vp-results-view:local')
  assert.notEqual(browseViewStorageKey('discover'), browseViewStorageKey('local'))
  // Discover remembers its view.
  assert.equal(initialBrowseView('discover', 'map'), 'map')
  assert.equal(initialBrowseView('discover', 'board'), 'board')
  assert.equal(initialBrowseView('discover', null), 'list')
  // Local lands on List whatever was stored — on its own key, on
  // Discover's key, or anywhere else.
  assert.equal(initialBrowseView('local', 'map'), 'list')
  assert.equal(initialBrowseView('local', 'board'), 'list')
  assert.equal(initialBrowseView('local', 'list'), 'list')
  assert.equal(initialBrowseView('local', null), 'list')
})

test('a board card uses a real event photo and skips placeholders', () => {
  assert.equal(cardPhoto('https://cdn.example/gig.jpg'), 'https://cdn.example/gig.jpg')
  assert.equal(cardPhoto('https://picsum.photos/seed/bondi1/800/450'), null)
  assert.equal(cardPhoto(null), null)
  assert.equal(cardPhoto('/placeholders/music/square.webp'), null)
})
