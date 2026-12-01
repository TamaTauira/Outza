/**
 * Gesture rules for a map that sits inside a scrolling page.
 *
 * Page scroll must never zoom the map: the Local neighbourhood map
 * (components/local-neighbourhood-map.tsx) already sets
 * `scrollWheelZoom: false` when it creates its Leaflet map, and only
 * re-enables wheel zoom while it is expanded to a fixed full-screen
 * mode. MapView has no expanded mode, so wheel zoom stays off and
 * zooming is left to the +/− buttons, pinch and double-tap/double-click.
 *
 * One finger is page scroll too. On a coarse (touch) pointer, Leaflet
 * dragging would swallow the swipe and trap the visitor on the map, so
 * dragging is off there; pinch zoom (`touchZoom`) and double-tap/
 * double-click zoom (`doubleClickZoom` — Leaflet synthesises double-tap
 * into double-click) stay on as deliberate gestures. On a fine pointer
 * (mouse/trackpad) drag-panning is not page scroll, so dragging stays on.
 */
export interface MapGestureOptions {
  scrollWheelZoom: false
  dragging: boolean
  touchZoom: true
  doubleClickZoom: true
}

export function mapGestureOptions(coarsePointer: boolean): MapGestureOptions {
  return {
    scrollWheelZoom: false,
    dragging: !coarsePointer,
    touchZoom: true,
    doubleClickZoom: true,
  }
}

/** True when the visitor's primary pointer is a finger, not a mouse. */
export function hasCoarsePointer(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches
}
