import assert from 'node:assert/strict'
import test from 'node:test'
import { displayFileUrl, displayMasterUrl, displayWidths, estimateDisplayStorage, eventPictureFrom } from './display-spec'

test('display widths never grow past the source', () => {
  assert.deepEqual(displayWidths(2400), [480, 960, 1440])
  assert.deepEqual(displayWidths(960), [480, 960])
  assert.deepEqual(displayWidths(300), [300])
  assert.deepEqual(displayWidths(16), [])
})

test('a pending manifest is not a picture, and a stored one keeps its own files', () => {
  assert.equal(eventPictureFrom({ imageDisplay: { v: 1, pending: true } }), null)
  assert.equal(eventPictureFrom({ imageDisplay: null }), null)
  const picture = eventPictureFrom({
    imageWidth: 800,
    imageHeight: 600,
    imageColor: '#112233',
    imageBlur: 'data:image/webp;base64,abc',
    imageUrl: 'https://img.example/abc.jpg',
    imageDisplay: { v: 1, base: 'https://cdn.example/event-display/abc/', widths: [480] , hash: 'abc', sourceUrl: 'https://img.example/abc.jpg'},
  })
  assert.equal(picture?.width, 800)
  assert.equal(picture?.lowQuality, false)
  assert.equal(displayMasterUrl(picture!), 'https://cdn.example/event-display/abc/w480.webp')
  assert.equal(displayFileUrl(picture!.base, 480, 'avif'), 'https://cdn.example/event-display/abc/w480.avif')
})

test('only a tiny source is low quality, and an old flag on a real photo is ignored', () => {
  const small = eventPictureFrom({
    imageWidth: 140,
    imageHeight: 140,
    imageUrl: 'https://img.example/tiny.jpg',
    imageDisplay: { v: 1, base: 'https://cdn.example/event-display/tiny/', widths: [140] , hash: 'tiny', sourceUrl: 'https://img.example/tiny.jpg'},
  })
  assert.equal(small?.lowQuality, true)
  assert.equal(small?.base, 'https://cdn.example/event-display/tiny')
  const tile = eventPictureFrom({
    imageWidth: 472,
    imageHeight: 315,
    imageUrl: 'https://img.example/tile.jpg',
    imageDisplay: { v: 1, lowQuality: true, base: 'https://cdn.example/event-display/tile/', widths: [472] , hash: 'tile', sourceUrl: 'https://img.example/tile.jpg'},
  })
  assert.equal(tile?.lowQuality, false)
  const flagged = eventPictureFrom({
    imageWidth: 1440,
    imageHeight: 960,
    imageUrl: 'https://img.example/flag.jpg',
    imageDisplay: { v: 1, lowQuality: true, base: 'https://cdn.example/event-display/flag/', widths: [480, 960, 1440] , hash: 'flag', sourceUrl: 'https://img.example/flag.jpg'},
  })
  assert.equal(flagged?.lowQuality, false)
})

test('storage estimate counts both formats at each width', () => {
  const estimate = estimateDisplayStorage(10)
  assert.equal(estimate.files, 60)
  assert.equal(estimate.bytes, 60 * 24 * 1024)
  assert.deepEqual(estimateDisplayStorage(0), { files: 0, bytes: 0 })
})
