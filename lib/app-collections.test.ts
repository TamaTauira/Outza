import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  classifyCollectionsWrite,
  collectionsAgeGate,
  storedEventIds,
  upsertCollectionId,
} from './app-collections'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// A fixed "now" so conservative ages are exact: on 2026-06-15 the
// youngest age for a birth year is 2026 - year - 1.
const NOW = new Date('2026-06-15T00:00:00Z')

test('the age gate: undeclared and under-15 cannot add, 15-17 and adults can', () => {
  const undeclared = collectionsAgeGate(null, NOW)
  assert.equal(undeclared?.status, 403)
  assert.equal(undeclared?.code, 'age_declaration_required')
  assert.equal(undeclared?.ageState, 'unascertained')
  assert.equal(collectionsAgeGate(undefined, NOW)?.code, 'age_declaration_required')

  const under15 = collectionsAgeGate(2011, NOW)
  assert.equal(under15?.status, 403)
  assert.equal(under15?.code, 'below_minimum_age')

  assert.equal(collectionsAgeGate(2010, NOW), null, 'youngest 15 may add')
  assert.equal(collectionsAgeGate(2008, NOW), null, 'youngest 17 may add')
  assert.equal(collectionsAgeGate(2007, NOW), null, 'youngest 18 may add')
})

test('write classification: delete and pure removal are never additions', () => {
  const stored = new Set(['ev1', 'ev2'])
  assert.equal(classifyCollectionsWrite({ deleteId: 'col-1' }, null), 'delete')
  assert.equal(
    classifyCollectionsWrite(
      { collection: { id: 'col-1', name: 'Renamed', events: [{ id: 'ev1' }] } },
      stored,
    ),
    'removal',
    'subset upsert (removal/rename) is ungated',
  )
  assert.equal(
    classifyCollectionsWrite(
      { collection: { id: 'col-1', name: 'Same', events: [] } },
      stored,
    ),
    'removal',
    'emptying a stored collection is a removal',
  )
})

test('write classification: creates and new events are additions, fail-closed', () => {
  const stored = new Set(['ev1'])
  assert.equal(
    classifyCollectionsWrite(
      { collection: { id: 'col-new', name: 'New', events: [] } },
      null,
    ),
    'addition',
    'creating even an empty collection is gated',
  )
  assert.equal(
    classifyCollectionsWrite(
      { collection: { id: 'col-1', name: 'X', events: [{ id: 'ev1' }, { id: 'ev2' }] } },
      stored,
    ),
    'addition',
  )
  assert.equal(
    classifyCollectionsWrite(
      { collection: { id: 'col-1', name: 'X', events: [{ id: 'ev1' }, 'junk'] } },
      stored,
    ),
    'addition',
    'a malformed event entry never reads as a removal',
  )
  assert.equal(
    classifyCollectionsWrite(
      { collection: { id: 'col-1', name: 'X', events: [{ title: 'no id' }] } },
      stored,
    ),
    'addition',
  )
})

test('write classification: unrecognisable bodies delegate to the web handler', () => {
  for (const bad of [
    null, undefined, 'x', 1, [], {},
    { collections: [] },
    { collection: { name: 'No id', events: [] } },
    { collection: { id: 'bad id!', name: 'X', events: [] } },
    { collection: { id: 'col-1', name: 'X', events: 'nope' } },
    { deleteId: '' },
    { deleteId: 42 },
  ]) {
    assert.equal(classifyCollectionsWrite(bad, null), 'invalid', JSON.stringify(bad))
  }
})

test('stored ids and upsert id read defensively', () => {
  assert.deepEqual(
    [...storedEventIds([{ id: 'a' }, { id: 'b' }, { id: 3 }, 'junk', null])].sort(),
    ['a', 'b'],
  )
  assert.equal(storedEventIds('nope').size, 0)
  assert.equal(storedEventIds(null).size, 0)
  assert.equal(upsertCollectionId({ collection: { id: 'col-abc_1' } }), 'col-abc_1')
  assert.equal(upsertCollectionId({ collection: { id: 'x'.repeat(81) } }), null)
  assert.equal(upsertCollectionId({}), null)
})

test('the app door delegates to the web handlers and keeps its posture', () => {
  const route = read('../app/api/app/v1/me/collections/route.ts')
  assert.match(route, /authenticateAppRequest\(req\)/)
  assert.match(route, /handleCollectionsGet\(req, depsFor\(me\)\)/)
  assert.match(route, /handleCollectionsPost\(req, depsFor\(me\)\)/)
  assert.match(route, /code: 'unauthorized'/)
  assert.match(route, /code: 'collections_rate_limited'/)
  assert.match(route, /'cache-control': 'no-store'/)
  // The gate is consulted only on the addition path.
  assert.match(route, /judged === 'addition'/)
})
