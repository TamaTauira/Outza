/** Single source of truth for the VibePeep map look (Map page + every detail-page map). */
import type { StyleSpecification } from 'maplibre-gl'
import { MAP_STYLE_DARK } from './map-style-dark'

/** Light is OpenFreeMap's stock Positron style. Dark is VibePeep's own style
 * (lib/map-style-dark), shipped in-repo because the stock dark style's
 * palette renders as a black void — see that file for the details. */
export const MAP_STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron'
export { MAP_STYLE_DARK }

/** Keyless OpenFreeMap vector tiles (OpenMapTiles schema, OpenStreetMap data). Commercial use is allowed. Attribution is required and must stay visible. */
export const MAP_ATTRIBUTION = '© <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'
export const MAP_MAX_ZOOM = 18

/** Basemap style for the current site theme: the stock style URL for light,
 * the in-repo style object for dark. MapLibre loads it inside the Leaflet map. */
export function vibeMapStyle(dark: boolean): string | StyleSpecification {
  return dark ? MAP_STYLE_DARK : MAP_STYLE_LIGHT
}

/** Orange teardrop. The tip is the place, so the icon anchors at the bottom. */
export function eventPinHtml(color = '#FF7A35', letter = ''): string {
  const ink = '#1c1916'
  const mark = letter
    ? `<text x="18" y="20.5" text-anchor="middle" font-family="inherit" font-size="12" font-weight="700" fill="${ink}">${letter}</text>`
    : `<circle cx="18" cy="16" r="4.5" fill="${ink}"/>`
  return `<svg class="se-pin" width="36" height="46" viewBox="0 0 36 46" aria-hidden="true">
    <path d="M18 44.2C18 44.2 4 28.2 4 16.2a14 14 0 1 1 28 0C32 28.2 18 44.2 18 44.2z" fill="${color}" stroke="#fff" stroke-width="2"/>
    <circle cx="18" cy="16" r="8.2" fill="#fff"/>
    ${mark}
  </svg>`
}

export const EVENT_PIN_SIZE: [number, number] = [36, 46]
export const EVENT_PIN_ANCHOR: [number, number] = [18, 44]

/** The board map's category pin: the home-page category tile itself
 * (owner's Option 1, 2026-12-01). A 30x30 rounded square (9px radius) in
 * the category tint — the category colour blended 13% over white, in
 * both themes — carrying the category's Lucide glyph at 19px in the full
 * category colour, with a 1.5px white border and a soft drop shadow
 * (the .se-marker-tile rules in globals.css). The pin is centred on the
 * event's true position, so the anchor is the tile's centre. */
export const CATEGORY_PIN_SIZE = 30

/** The pin colour for an event whose category has no colour of its own:
 * the brand orange every map surface falls back to. */
export const PIN_FALLBACK_COLOR = '#FF7A35'
export const CATEGORY_PIN_ANCHOR: [number, number] = [15, 15]

/** The Headliner halo: the tier gold at 28% as a ring around the tile,
 * plus the lift shadow — the halo the old gold disc carried, kept
 * identical for the tile rendering. */
export const TIER_PIN_HALO_SHADOW = '0 0 0 6px rgba(245,183,0,.28), 0 6px 18px rgba(0,0,0,.3)'

/** The category colour blended 13% over white — the home-page tile tint. */
export function categoryTint(color: string): string {
  const hex = /^#([0-9a-fA-F]{6})$/.exec(color.trim())
  if (!hex) return color
  const n = parseInt(hex[1], 16)
  const mix = (c: number) => Math.round(c * 0.13 + 255 * 0.87)
  return `rgb(${mix((n >> 16) & 255)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`
}

/**
 * The categories' Lucide glyphs, keyed by category name: the exact inner
 * SVG the category chips render (the same icons `categoryIcon` in
 * lib/board maps each name to — Music, Palette, Trophy, UtensilsCrossed,
 * Baby, PartyPopper, Users, Briefcase, Leaf, GraduationCap). Leaflet
 * markers are HTML strings, so the glyph is inlined as SVG here rather
 * than mounted as a Lucide component.
 */
export const CATEGORY_PIN_GLYPHS: Record<string, string> = {
  "Music": "<path d=\"M9 18V5l12-2v13\"></path><circle cx=\"6\" cy=\"18\" r=\"3\"></circle><circle cx=\"18\" cy=\"16\" r=\"3\"></circle>",
  "Arts & Culture": "<circle cx=\"13.5\" cy=\"6.5\" r=\".5\" fill=\"currentColor\"></circle><circle cx=\"17.5\" cy=\"10.5\" r=\".5\" fill=\"currentColor\"></circle><circle cx=\"8.5\" cy=\"7.5\" r=\".5\" fill=\"currentColor\"></circle><circle cx=\"6.5\" cy=\"12.5\" r=\".5\" fill=\"currentColor\"></circle><path d=\"M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z\"></path>",
  "Sports": "<path d=\"M6 9H4.5a2.5 2.5 0 0 1 0-5H6\"></path><path d=\"M18 9h1.5a2.5 2.5 0 0 0 0-5H18\"></path><path d=\"M4 22h16\"></path><path d=\"M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22\"></path><path d=\"M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22\"></path><path d=\"M18 2H6v7a6 6 0 0 0 12 0V2Z\"></path>",
  "Food & Drink": "<path d=\"m16 2-2.3 2.3a3 3 0 0 0 0 4.2l1.8 1.8a3 3 0 0 0 4.2 0L22 8\"></path><path d=\"M15 15 3.3 3.3a4.2 4.2 0 0 0 0 6l7.3 7.3c.7.7 2 .7 2.8 0L15 15Zm0 0 7 7\"></path><path d=\"m2.1 21.8 6.4-6.3\"></path><path d=\"m19 5-7 7\"></path>",
  "Family": "<path d=\"M9 12h.01\"></path><path d=\"M15 12h.01\"></path><path d=\"M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5\"></path><path d=\"M19 6.3a9 9 0 0 1 1.8 3.9 2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1\"></path>",
  "Nightlife": "<path d=\"M5.8 11.3 2 22l10.7-3.79\"></path><path d=\"M4 3h.01\"></path><path d=\"M22 8h.01\"></path><path d=\"M15 2h.01\"></path><path d=\"M22 20h.01\"></path><path d=\"m22 2-2.24.75a2.9 2.9 0 0 0-1.96 3.12c.1.86-.57 1.63-1.45 1.63h-.38c-.86 0-1.6.6-1.76 1.44L14 10\"></path><path d=\"m22 13-.82-.33c-.86-.34-1.82.2-1.98 1.11c-.11.7-.72 1.22-1.43 1.22H17\"></path><path d=\"m11 2 .33.82c.34.86-.2 1.82-1.11 1.98C9.52 4.9 9 5.52 9 6.23V7\"></path><path d=\"M11 13c1.93 1.93 2.83 4.17 2 5-.83.83-3.07-.07-5-2-1.93-1.93-2.83-4.17-2-5 .83-.83 3.07.07 5 2Z\"></path>",
  "Community": "<path d=\"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2\"></path><circle cx=\"9\" cy=\"7\" r=\"4\"></circle><path d=\"M22 21v-2a4 4 0 0 0-3-3.87\"></path><path d=\"M16 3.13a4 4 0 0 1 0 7.75\"></path>",
  "Business": "<path d=\"M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16\"></path><rect width=\"20\" height=\"14\" x=\"2\" y=\"6\" rx=\"2\"></rect>",
  "Wellness": "<path d=\"M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z\"></path><path d=\"M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12\"></path>",
  "Education": "<path d=\"M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z\"></path><path d=\"M22 10v6\"></path><path d=\"M6 12.5V16a6 3 0 0 0 12 0v-3.5\"></path>",
}

/** The fallback glyph for a pin whose category has no glyph of its
 * own: Lucide Sparkles — the same fallback `categoryIcon` in lib/board
 * gives the category chips for a name outside the catalogue (owner,
 * 2026-12-02). */
export const UNCATEGORISED_PIN_GLYPH = '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"></path><path d="M20 3v4"></path><path d="M22 5h-4"></path><path d="M4 17v2"></path><path d="M5 18H3"></path>'

/**
 * One board-map pin as an HTML string. `color` is the category colour
 * (the caller falls back to brand orange for an unknown category); the
 * glyph is looked up by the category name exactly as stored, and a name
 * with no glyph — no category, or one outside the catalogue — carries
 * the Sparkles fallback on a brand-orange tile.
 *
 * A promoted pin is the same tile with a 3px ring in its tier colour
 * (owner's Option 1, 2026-12-01): the caller passes the tier colour
 * from the tier definition in lib/tiers, and Headliner additionally
 * carries the gold halo over the tile's base shadow.
 */
export function categoryPinHtml(category: string | null | undefined, color: string, tier?: { color: string; halo?: boolean }): string {
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(color.trim()) ? color.trim() : PIN_FALLBACK_COLOR
  const glyph = category ? CATEGORY_PIN_GLYPHS[category] : undefined
  const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="19" height="19" aria-hidden="true">${glyph ?? UNCATEGORISED_PIN_GLYPH}</svg>`
  const rawRing = tier && typeof tier.color === 'string' ? tier.color.trim() : ''
  const ringColor = /^#[0-9a-fA-F]{6}$/.test(rawRing) ? rawRing : null
  const border = ringColor ? `border-color:${ringColor};border-width:3px` : 'border-color:#fff'
  const shadow = ringColor && tier?.halo ? `;box-shadow:${TIER_PIN_HALO_SHADOW}` : ''
  return `<div class="se-marker se-marker-tile" style="width:${CATEGORY_PIN_SIZE}px;height:${CATEGORY_PIN_SIZE}px;background-color:${categoryTint(safeColor)};color:${safeColor};${border}${shadow}">${mark}</div>`
}
