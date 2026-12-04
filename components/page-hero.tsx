import type { ReactNode } from 'react'
import { HeroCard, ITINERARY_HERO_SRC, SAVED_HERO_SRC, TOGETHER_HERO_SRC } from '@/components/hero-card'

/**
 * Picture, title and one lede. Plan, Saved and Together all use
 * this, so the padding, title size and lede size cannot drift. Home and
 * Local keep HeroCard because their heroes also carry search. The title
 * is solid ink, not brand gradient: the gradient is rationed to the
 * logo and the one primary CTA per screen (R-18).
 *
 * B27 (audit v3 H5, Option B — owner approved): callers pass `slim`
 * when the visitor is signed in, and the hero keeps its artwork at
 * ~150px instead of 288px. Signed-out rendering is untouched.
 */
type PageHeroSpec = { title: string; lede: string; image: string; imageClassName?: string; clampLedeWhenSlim: boolean }

export type PageHeroVariant = 'itinerary' | 'saved' | 'together'

const PAGES: Record<PageHeroVariant, PageHeroSpec> = {
  itinerary: {
    title: 'Make a day of it.',
    lede: 'Line up the good stuff. The gig, the dinner, the drinks and everything in between.',
    image: ITINERARY_HERO_SRC,
    // B27 (H5 Option B): the lede wraps whole inside the slim 150px —
    // no clamp needed on this surface.
    clampLedeWhenSlim: false,
  },
  saved: {
    title: 'The keepers.',
    lede: 'Your little collection of good times.',
    image: SAVED_HERO_SRC,
    // The keeper art is square: on wide, short heroes centre the crop on the
    // face instead of the frame's vertical middle, which slices the eyes.
    imageClassName: 'object-cover object-[50%_42%]',
    // B27 (H5 Option B): the filter/view control row shares the slim
    // 150px with the lede, so the lede takes the staged one-line clamp.
    // Audit v4 N4: the copy itself is now short enough to fit that one
    // line whole at 390px — no mid-sentence ellipsis. Height and
    // structure are the owner-settled ones and do not change.
    clampLedeWhenSlim: true,
  },
  together: {
    title: 'Plan it with your people.',
    lede: 'Shortlist a few events, send one link, and vote. Guests can join without making an account.',
    image: TOGETHER_HERO_SRC,
    // B27 (H5 Option B): the lede wraps whole inside the slim 150px —
    // no clamp needed on this surface.
    clampLedeWhenSlim: false,
  },
}

export function PageHero({ variant, slim = false, children }: { variant: PageHeroVariant; slim?: boolean; children?: ReactNode }) {
  const current = PAGES[variant]
  return (
    <HeroCard
      image={current.image}
      imageClassName={current.imageClassName}
      title={<span>{current.title}</span>}
      lede={current.lede}
      slim={slim}
      slimClampLede={slim && current.clampLedeWhenSlim}
    >
      {children}
    </HeroCard>
  )
}
