/** Shared visitor copy. "Plan" is an Ask plan or a Together plan, never the Itinerary. */

export const COPY = {
  addToItinerary: 'Add to Itinerary',
  onItinerary: 'On your Itinerary',
  addedToItinerary: 'Added to your Itinerary',
  removedFromItinerary: 'Removed from your Itinerary',
  viewItinerary: 'View',
  saved: 'Saved',
  removedFromSaved: 'Removed from Saved',
  browse: "Browse what's on",
  search: 'Search',
  startFresh: 'Start fresh',
  clearPicks: 'Clear picks',
  signIn: 'Sign in',
  timeNotListed: 'Time not listed',
  priceFallback: 'See website',
  acceptPlan: 'Accept whole plan',
  keepStop: 'Keep this stop',
  swapStop: 'Find a different event',
  removeStop: 'Remove stop',
  addStop: 'Add a stop',
  shufflePlan: 'Shuffle',
  sharePlan: 'Share plan',
  calendarPlan: 'Add to calendar',
  undo: 'Undo',
  /** Homepage hero subtext (B6 wedge). The only source for this line. */
  homeHero: (city: string) => `Every gig, market and free thing in ${city} tonight — one list, no ticket spam. We never sell tickets.`,
  /** The wedge while the board's city is still resolving: no city named,
   * so the server seed's city is never presented as the chosen one. */
  homeHeroPending: 'Every gig, market and free thing tonight — one list, no ticket spam. We never sell tickets.',
  /** The hero's one join ask, shown to signed-out visitors only (B6). */
  heroJoinCta: 'Save your first event — free',
} as const
