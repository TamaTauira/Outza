import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { imageWillExpire, listingPicture, usableSourceImage } from './local-images'

test('a source picture is a real url, not stock or a holding image', () => {
  assert.equal(usableSourceImage('https://images.humanitix.com/i/abc.png@seo-500.jpg'), 'https://images.humanitix.com/i/abc.png@original')
  assert.equal(usableSourceImage('https://picsum.photos/seed/x/800'), null)
  assert.equal(usableSourceImage('/placeholders/community/hero.webp'), null)
  assert.equal(usableSourceImage(null), null)
})

test('presigned object-store links are not stored', () => {
  assert.equal(imageWillExpire('https://files.example/banner.jpg?X-Amz-Signature=abc'), true)
  assert.equal(imageWillExpire('https://images.humanitix.com/i/abc.png@original'), false)
})

test('an organiser upload wins over the source picture', () => {
  const pub = (path: string) => `https://cdn.example/${path}`
  assert.equal(listingPicture('local-images/a.webp', 'https://images.humanitix.com/i/abc.png@original', pub), 'https://cdn.example/local-images/a.webp')
  assert.equal(listingPicture(null, 'https://images.humanitix.com/i/abc.png@original', pub), 'https://images.humanitix.com/i/abc.png@original')
  assert.equal(listingPicture(null, null, pub), null)
})

test('a locked listing never shows the source picture (audit v4 N10)', () => {
  const pub = (path: string) => `https://cdn.example/${path}`
  // Locked: the source picture is suppressed, so every surface falls back
  // to the category holding image — and no refresh can bring the photo back.
  assert.equal(listingPicture(null, 'https://images.humanitix.com/i/abc.png@original', pub, true), null)
  assert.equal(listingPicture(null, 'https://images.humanitix.com/i/abc.png@original', pub, false), 'https://images.humanitix.com/i/abc.png@original')
  assert.equal(listingPicture(null, 'https://images.humanitix.com/i/abc.png@original', pub), 'https://images.humanitix.com/i/abc.png@original')
  // The lister's own upload is a deliberate act, not the source picture:
  // it still wins over the lock.
  assert.equal(listingPicture('local-images/a.webp', 'https://images.humanitix.com/i/abc.png@original', pub, true), 'https://cdn.example/local-images/a.webp')
})

test('the image lock is threaded through both picture call sites and the import', () => {
  const route = readFileSync(new URL('../app/api/local/route.ts', import.meta.url), 'utf8')
  const load = readFileSync(new URL('../app/local/listing-load.ts', import.meta.url), 'utf8')
  const imp = readFileSync(new URL('./local-import.ts', import.meta.url), 'utf8')
  assert.ok(route.includes('imageLocked: true'), 'the Local feed must select imageLocked')
  assert.ok(route.includes('listingPicture(l.imagePath, l.sourceImageUrl, publicUrl, l.imageLocked)'), 'the Local feed must pass the lock to listingPicture')
  assert.ok(load.includes('imageLocked: true'), 'the detail loader must select imageLocked')
  assert.ok(load.includes('listingPicture(imagePath, sourceImageUrl, publicUrl, imageLocked)'), 'the detail loader must pass the lock to listingPicture')
  assert.ok(imp.includes('!existing?.imageLocked'), 'the local import must not write the source picture onto a locked listing')
})
