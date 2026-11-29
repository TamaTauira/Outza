/** MapLibre vector basemap inside Leaflet, so the Map page can keep its clusters. */
import { setWorkerUrl } from 'maplibre-gl'
import { guardGlLayer } from '@/lib/leaflet-map'
import { MAP_MAX_ZOOM, vibeMapStyle } from '@/lib/map-style'
import 'maplibre-gl/dist/maplibre-gl.css'

// Turbopack rewrites import.meta.url, so MapLibre's relative worker URL 404s.
// The worker file is the package's own module worker, copied to /public.
if (typeof window !== 'undefined') setWorkerUrl('/maplibre-gl-worker.mjs')

let pluginPromise: Promise<unknown> | null = null

function loadPlugin() {
  pluginPromise ??= import('@maplibre/maplibre-gl-leaflet').catch((err) => {
    // A failed chunk load must not stick: clear the cache so the next
    // createBasemap call retries the import instead of re-throwing forever.
    pluginPromise = null
    throw err
  })
  return pluginPromise
}

/**
 * Start the MapLibre chunk downloading now. createBasemap awaits the same
 * promise, so calling this when the map mounts lets the basemap code load in
 * parallel with Leaflet and the events fetch instead of after them.
 */
export function preloadBasemap() {
  void loadPlugin().catch(() => { /* createBasemap surfaces the failure */ })
}

export async function createBasemap(L: any, dark: boolean) {
  const mod = await loadPlugin()
  const maplibreGL = (mod as { default?: (options: object) => any }).default
    ?? (mod as { maplibreGL?: (options: object) => any }).maplibreGL
    ?? (L.maplibreGL as ((options: object) => any) | undefined)
  if (!maplibreGL) throw new Error('MapLibre layer failed to load')
  const layer = maplibreGL({
    style: vibeMapStyle(dark),
    maxZoom: MAP_MAX_ZOOM + 1,
    interactive: false,
    attributionControl: false,
  })
  guardGlLayer(layer)
  return layer
}

/**
 * Call `cb` once the basemap has loaded (style and its initial resources —
 * individual tiles may still stream in). The Leaflet layer never
 * re-fires the GL map's load as a Leaflet event (checked against
 * @maplibre/maplibre-gl-leaflet 0.1.4: the plugin has no fire('load'); it only
 * listens to the GL load internally to swap attribution), so a caller waiting
 * on layer.once('load') waits forever and only a fallback timer saves it —
 * the map loader used to sit for a fixed 2.5s after the layer was added even
 * when the pins were already rendered underneath it. Readiness lives on the
 * GL map itself. The layer must already be added to a map. Returns an
 * unsubscribe function.
 */
export function onBasemapReady(layer: any, cb: () => void): () => void {
  const gl = typeof layer?.getMaplibreMap === 'function' ? layer.getMaplibreMap() : layer?._glMap
  // No GL map means the layer was never really added; stay silent and let
  // the caller's fallback timer decide rather than claiming a paint that
  // never happened.
  if (!gl) return () => { }
  if (typeof gl.loaded === 'function' && gl.loaded()) { cb(); return () => { } }
  let fired = false
  const handler = () => { if (!fired) { fired = true; cb() } }
  gl.once('load', handler)
  return () => { try { gl.off?.('load', handler) } catch { /* the GL map is already gone */ } }
}
