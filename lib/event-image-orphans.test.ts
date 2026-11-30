import assert from 'node:assert/strict'
import test from 'node:test'
import {
  EVENT_IMAGE_ORPHAN_MIN_AGE_MS,
  planEventImageOrphans,
  uploadHashFromKey,
  uploadHashFromUrl,
  uploadHashesFromText,
  type StoredUploadObject,
} from './event-image-orphans'

const NOW = new Date(Date.UTC(2026, 10, 30, 12, 0, 0))
const PREFIX = 'folder/public/event-images/'
const OLD = new Date(NOW.getTime() - EVENT_IMAGE_ORPHAN_MIN_AGE_MS - 60_000)
const YOUNG = new Date(NOW.getTime() - 60_000)

const HASH_A = 'a'.repeat(40)
const HASH_B = '0123456789abcdef0123456789abcdef01234567'
const HASH_C = 'c'.repeat(40)

const obj = (name: string, lastModified: Date): StoredUploadObject => ({ key: `${PREFIX}${name}`, lastModified })
const upload = (hash: string, lastModified: Date) => obj(`${hash}.webp`, lastModified)

test('uploadHashFromUrl reads the hash out of an uploaded-image URL', () => {
  assert.equal(uploadHashFromUrl(`https://cdn.example.com/folder/public/event-images/${HASH_B}.webp`), HASH_B)
  assert.equal(uploadHashFromUrl(`https://bucket.s3.us-west-2.amazonaws.com/public/event-images/${HASH_A}.webp?v=2`), HASH_A)
})

test('uploadHashFromUrl refuses anything that is not the upload shape', () => {
  assert.equal(uploadHashFromUrl(null), null)
  assert.equal(uploadHashFromUrl(''), null)
  assert.equal(uploadHashFromUrl('https://images.example.com/poster.jpg'), null)
  // Pipeline folder URLs are not uploads.
  assert.equal(uploadHashFromUrl(`https://cdn.example.com/public/event-images/${HASH_A}/original.webp`), null)
  assert.equal(uploadHashFromUrl(`https://cdn.example.com/public/event-images/${HASH_A}/card-400.webp`), null)
  // Not a sha1 name, wrong extension, uppercase hash.
  assert.equal(uploadHashFromUrl('https://cdn.example.com/public/event-images/poster.webp'), null)
  assert.equal(uploadHashFromUrl(`https://cdn.example.com/public/event-images/${HASH_A}.png`), null)
  assert.equal(uploadHashFromUrl(`https://cdn.example.com/public/event-images/${'A'.repeat(40)}.webp`), null)
})

test('uploadHashesFromText finds every upload hash in a blob, once each', () => {
  // A Postgres text[] literal, as the pass reads galleryUrls::text.
  const pgText = `{"https://cdn.example.com/folder/public/event-images/${HASH_A}.webp","https://cdn.example.com/folder/public/event-images/${HASH_B}.webp"}`
  assert.deepEqual(uploadHashesFromText(pgText).sort(), [HASH_A, HASH_B].sort())
  // Duplicates collapse; folder URLs and non-uploads contribute nothing.
  const mixed = `["https://x.example/event-images/${HASH_A}.webp", "https://x.example/event-images/${HASH_A}.webp", "https://x.example/event-images/${HASH_C}/original.webp", "https://x.example/poster.jpg"]`
  assert.deepEqual(uploadHashesFromText(mixed), [HASH_A])
  assert.deepEqual(uploadHashesFromText(''), [])
  assert.deepEqual(uploadHashesFromText(null), [])
})

test('uploadHashFromKey reads top-level upload keys and nothing else', () => {
  assert.equal(uploadHashFromKey(`${PREFIX}${HASH_A}.webp`, PREFIX), HASH_A)
  assert.equal(uploadHashFromKey(`${PREFIX}${HASH_A}/original.webp`, PREFIX), null)
  assert.equal(uploadHashFromKey(`folder/public/local-images/${HASH_A}.webp`, PREFIX), null)
  assert.equal(uploadHashFromKey(`${PREFIX}poster.webp`, PREFIX), null)
})

test('an old, unreferenced upload is planned for deletion', () => {
  const plan = planEventImageOrphans({ objects: [upload(HASH_A, OLD)], referencedHashes: new Set(), prefix: PREFIX, now: NOW })
  assert.deepEqual(plan.deleteKeys, [`${PREFIX}${HASH_A}.webp`])
  assert.equal(plan.capped, 0)
})

test('a referenced upload is never deleted, however old', () => {
  const ancient = new Date(NOW.getTime() - 365 * 24 * 60 * 60 * 1000)
  const plan = planEventImageOrphans({
    objects: [upload(HASH_A, ancient)],
    referencedHashes: new Set([HASH_A]),
    prefix: PREFIX,
    now: NOW,
  })
  assert.deepEqual(plan.deleteKeys, [])
  assert.equal(plan.referenced, 1)
})

test('a young orphan is never deleted, however unreferenced', () => {
  const plan = planEventImageOrphans({ objects: [upload(HASH_A, YOUNG)], referencedHashes: new Set(), prefix: PREFIX, now: NOW })
  assert.deepEqual(plan.deleteKeys, [])
  assert.equal(plan.tooYoung, 1)
})

test('an upload exactly at the minimum age is old enough', () => {
  const boundary = new Date(NOW.getTime() - EVENT_IMAGE_ORPHAN_MIN_AGE_MS)
  const plan = planEventImageOrphans({ objects: [upload(HASH_A, boundary)], referencedHashes: new Set(), prefix: PREFIX, now: NOW })
  assert.deepEqual(plan.deleteKeys, [`${PREFIX}${HASH_A}.webp`])
})

test('pipeline folders and other shapes under the prefix are never candidates', () => {
  const objects = [
    obj(`${HASH_A}/original.webp`, OLD),
    obj(`${HASH_A}/card-400.webp`, OLD),
    obj(`${HASH_A}/hero-1200.avif`, OLD),
    obj('poster.webp', OLD),
    obj(`${HASH_A}.png`, OLD),
    obj(`${'A'.repeat(40)}.webp`, OLD),
    { key: 'folder/public/local-images/' + `${HASH_C}.webp`, lastModified: OLD },
  ]
  const plan = planEventImageOrphans({ objects, referencedHashes: new Set(), prefix: PREFIX, now: NOW })
  assert.deepEqual(plan.deleteKeys, [])
  assert.equal(plan.otherShape, objects.length)
})

test('deletions are oldest-first and capped per run', () => {
  const older = new Date(OLD.getTime() - 86_400_000)
  const objects = [upload(HASH_B, OLD), upload(HASH_A, older), upload(HASH_C, OLD)]
  const plan = planEventImageOrphans({ objects, referencedHashes: new Set(), prefix: PREFIX, now: NOW, maxDeletions: 2 })
  assert.deepEqual(plan.deleteKeys, [`${PREFIX}${HASH_A}.webp`, `${PREFIX}${HASH_B}.webp`])
  assert.equal(plan.capped, 1)
})

test('a mixed bucket plans exactly the old unreferenced uploads', () => {
  const objects = [
    upload(HASH_A, OLD), // referenced below
    upload(HASH_B, OLD), // the one orphan
    upload(HASH_C, YOUNG), // too young
    obj(`${HASH_B}/original.webp`, OLD), // pipeline folder for the same bytes — still not a candidate
  ]
  const plan = planEventImageOrphans({ objects, referencedHashes: new Set([HASH_A]), prefix: PREFIX, now: NOW })
  assert.deepEqual(plan.deleteKeys, [`${PREFIX}${HASH_B}.webp`])
  assert.equal(plan.referenced, 1)
  assert.equal(plan.tooYoung, 1)
  assert.equal(plan.otherShape, 1)
})
