/** Homepage line-up. List is the default. Board and Map are both
 * in-page modes of the same toggle, so a stored choice of either one
 * comes back — returning from an event restores the map the visitor
 * was using, filters and all, not just the board. */
export type LineupView = 'list' | 'board' | 'map'

export function lineupView(stored: string | null | undefined): LineupView {
  return stored === 'board' ? 'board' : stored === 'map' ? 'map' : 'list'
}

/**
 * View persistence is scoped per browse surface (audit v3 N5): the
 * Board/List/Map choice is remembered under a key that names its
 * surface, so one surface's choice can never land another surface in
 * a view it did not choose. Discover keeps the original key — its
 * remembered view is the behaviour shipped before this scoping — and
 * Local gets its own key.
 */
export type BrowseSurface = 'discover' | 'local'

export function browseViewStorageKey(surface: BrowseSurface): string {
  return surface === 'local' ? 'vp-results-view:local' : 'vp-results-view'
}

/**
 * The view a surface lands on. Discover remembers its view: a stored
 * Board or Map choice comes back. Local ALWAYS lands on List — its
 * listings lead, never a map — whatever any stored value says, so
 * this ignores `stored` for Local entirely.
 */
export function initialBrowseView(surface: BrowseSurface, stored: string | null | undefined): LineupView {
  return surface === 'local' ? 'list' : lineupView(stored)
}
