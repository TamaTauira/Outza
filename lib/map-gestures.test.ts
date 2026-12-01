import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mapGestureOptions } from './map-gestures'

test('page scroll never zooms the map, whatever the pointer', () => {
  assert.equal(mapGestureOptions(false).scrollWheelZoom, false)
  assert.equal(mapGestureOptions(true).scrollWheelZoom, false)
})

test('a mouse or trackpad keeps drag-panning', () => {
  const options = mapGestureOptions(false)
  assert.equal(options.dragging, true)
  assert.equal(options.touchZoom, true)
  assert.equal(options.doubleClickZoom, true)
})

test('one finger on touch scrolls the page instead of dragging the map, while pinch and double-tap zoom stay', () => {
  const options = mapGestureOptions(true)
  assert.equal(options.dragging, false)
  assert.equal(options.touchZoom, true)
  assert.equal(options.doubleClickZoom, true)
})
