'use client'

/**
 * The fresh account's first-run strip (P6, audit v2 H9): while a
 * signed-in account has no saves at all, this sits directly under
 * the hero and says what one save starts — the personal home above
 * the hero has nothing of theirs to show yet, and the signed-out
 * hero's "save your first event" pitch is gone once you join. The
 * moment the first save lands the strip unmounts for good (the
 * parent gates it on the live saved count) and the personal layer
 * takes over. It also stands down when the member's follows already
 * raise the "Your kind of night" rail (owner ruling, P6 follow-up):
 * the parent gates it on PersonalHome's own report of the rail, so
 * this strip never promises to build what is already built above
 * the hero. Copy is the owner's approved wording, verbatim.
 */
export function FirstRunStrip() {
  const scrollToTonight = () => {
    const rails = document.getElementById('home-rails')
    if (!rails) return
    // Tonight is the first rail section when it renders; on a thin
    // night the rails block itself is the honest landing. The scroll
    // lands with the site's standard anchor clearance (112px, the
    // scroll-mt-28 every other anchor uses) so the heading clears
    // the fixed header.
    const tonight = rails.querySelector('section[aria-label^="Tonight in"]') ?? rails
    const y = tonight.getBoundingClientRect().top + window.scrollY - 112
    window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' })
  }

  return (
    <section aria-label="Start with one save" className="mb-8 rounded-card border border-border bg-card px-4 py-3">
      <p className="text-sm">
        <span className="font-semibold">Start with one save</span>
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        Tap the bookmark on anything you like and it lands in Saved. We’ll build Your kind of night from what you save.
      </p>
      <button
        type="button"
        onClick={scrollToTonight}
        className="mt-3 inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition hover:brightness-105"
      >
        Browse tonight’s events
      </button>
    </section>
  )
}
