/** Homepage line-up. List is the default. Board and Map are both
 * in-page modes of the same toggle, so a stored choice of either one
 * comes back — returning from an event restores the map the visitor
 * was using, filters and all, not just the board. */
export type LineupView = 'list' | 'board' | 'map'

export function lineupView(stored: string | null | undefined): LineupView {
  return stored === 'board' ? 'board' : stored === 'map' ? 'map' : 'list'
}
