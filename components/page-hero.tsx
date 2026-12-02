import type { ReactNode } from 'react'
import { HeroCard, ITINERARY_HERO_SRC, SAVED_HERO_SRC, TOGETHER_HERO_SRC } from '@/components/hero-card'

/**
 * Picture, title and one lede. Plan, Saved and Together all use
 * this, so the padding, title size and lede size cannot drift. Home and
 * Local keep HeroCard because their heroes also carry search. The title
 * is solid ink, not brand gradient: the gradient is rationed to the
 * logo and the one primary CTA per screen (R-18).
 */
type PageHeroSpec = { title: string; lede: string; image: string; imageClassName?: string }

export type PageHeroVariant = 'itinerary' | 'saved' | 'together'

const PAGES: Record<PageHeroVariant, PageHeroSpec> = {
  itinerary: {
    title: 'Make a day of it.',
    lede: 'Line up the good stuff. The gig, the dinner, the drinks and everything in between.',
    image: ITINERARY_HERO_SRC,
  },
  saved: {
    title: 'The keepers.',
    lede: 'Your little collection of good times. All the things you’ve spotted, loved and don’t want to forget.',
    image: SAVED_HERO_SRC,
    // The keeper art is square: on wide, short heroes centre the crop on the
    // face instead of the frame's vertical middle, which slices the eyes.
    imageClassName: 'object-cover object-[50%_42%]',
  },
  together: {
    title: 'Plan it with your people.',
    lede: 'Shortlist a few events, send one link, and vote. Guests can join without making an account.',
    image: TOGETHER_HERO_SRC,
  },
}

export function PageHero({ variant, children }: { variant: PageHeroVariant; children?: ReactNode }) {
  const current = PAGES[variant]
  return (
    <HeroCard
      image={current.image}
      imageClassName={current.imageClassName}
      title={<span>{current.title}</span>}
      lede={current.lede}
    >
      {children}
    </HeroCard>
  )
}
