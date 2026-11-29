import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectionsPendingKey, collectionsStorageKey, mergeServerCollections, saneCollections, staleUpsertIds, type CollectionShape } from './collections-scope'

const col = (id: string, updatedAt: number, name = id): CollectionShape => ({ id, name, events: [], updatedAt })

test('collection storage keys are per account, never shared', () => {
  assert.equal(collectionsStorageKey(null), null)
  assert.equal(collectionsStorageKey(undefined), null)
  assert.equal(collectionsStorageKey(''), null)
  assert.equal(collectionsStorageKey('user-1'), 'vibepeep-collections-v1:user:user-1')
  assert.notEqual(collectionsStorageKey('user-1'), collectionsStorageKey('user-2'))
  assert.equal(collectionsPendingKey('user-1'), 'vibepeep-collections-pending-v1:user:user-1')
})

test('saneCollections drops rows that are not collections, repairs broken event lists', () => {
  const good = col('a', 1)
  const repaired = { id: 'c', name: 'x', events: [] }
  assert.deepEqual(saneCollections([good, null, { id: 3 }, { id: 'b' }, { id: 'c', name: 'x', events: 'no' }, 'junk']), [good, repaired])
  assert.deepEqual(saneCollections('nope'), [])
  assert.deepEqual(saneCollections(null), [])
})

test('merge keeps the server list when nothing is pending', () => {
  const server = [col('new', 30), col('mid', 20), col('old', 10)]
  assert.deepEqual(mergeServerCollections(server, [], []), server)
})

test('a pending upsert wins over the server copy of the same collection', () => {
  const server = [col('a', 20, 'Server name'), col('b', 10)]
  const edited = col('a', 25, 'Edited offline')
  assert.deepEqual(mergeServerCollections(server, [edited], []), [edited, col('b', 10)])
})

test('a stale pending upsert does not overwrite a newer server copy', () => {
  const server = [col('a', 30, 'Edited on the other device'), col('b', 10)]
  const stale = col('a', 25, 'Stale offline edit')
  assert.deepEqual(mergeServerCollections(server, [stale], []), server)
  // A tie goes to the pending copy: it is this device's latest intent.
  const tied = col('a', 30, 'Edited offline')
  assert.deepEqual(mergeServerCollections(server, [tied], []), [tied, col('b', 10)])
})

test('a pending delete removes the collection from the merged list', () => {
  const server = [col('a', 20), col('b', 10)]
  assert.deepEqual(mergeServerCollections(server, [], ['a']), [col('b', 10)])
  // A delete also beats a pending upsert of the same id.
  assert.deepEqual(mergeServerCollections(server, [col('a', 30)], ['a']), [col('b', 10)])
})

test('a collection the server has never seen is merged in by recency', () => {
  const server = [col('a', 20), col('b', 10)]
  const fresh = col('fresh', 15)
  assert.deepEqual(mergeServerCollections(server, [fresh], []), [col('a', 20), fresh, col('b', 10)])
})

test('staleUpsertIds flags only upserts the server has moved past', () => {
  const server = [col('a', 30), col('b', 10)]
  assert.deepEqual(staleUpsertIds(server, [col('a', 25)]), ['a'])
  assert.deepEqual(staleUpsertIds(server, [col('a', 30)]), [])
  assert.deepEqual(staleUpsertIds(server, [col('a', 35)]), [])
  assert.deepEqual(staleUpsertIds(server, [col('unseen', 1)]), [])
  assert.deepEqual(staleUpsertIds(server, []), [])
})
