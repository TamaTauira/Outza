import Image from 'next/image'
import type { ReactNode } from 'react'

/** City heroes keep the picked file names so a later swap is a file replace. */
const CITY_HERO: Record<string, string> = {
  sydney: '/heroes/sydney-option-1-hq.webp',
  melbourne: '/heroes/melbourne-option-2-hq.webp',
  perth: '/heroes/perth-option-2-hq.webp',
  brisbane: '/heroes/brisbane-option-2-hq.webp',
  adelaide: '/heroes/adelaide-option-2-hq.webp',
  'gold coast': '/heroes/gold-coast-option-2-hq.webp',
  canberra: '/heroes/canberra-option-2-hq.webp',
  newcastle: '/heroes/newcastle-option-2-hq.webp',
  hobart: '/heroes/hobart-option-2-hq.webp',
  darwin: '/heroes/darwin-option-2-hq.webp',
}

export function cityHeroSrc(city: string | null | undefined): string {
  const key = (city ?? 'sydney').trim().toLowerCase()
  return CITY_HERO[key] ?? CITY_HERO.sydney
}

export const SAVED_HERO_SRC = '/heroes/saved-option-2-hq.webp'
export const ITINERARY_HERO_SRC = '/heroes/itinerary-bike-1-hq.webp'
export const TOGETHER_HERO_SRC = '/heroes/together-crew-1-hq.webp'

/**
 * Shared header card for Home, Local, Saved, Itinerary and Together.
 * Same radius, same inner padding, gradient headline, image anchored right
 * so Tummer stays in frame when the card is narrow.
 *
 * The default rendering is the original one, byte for byte — Local and the
 * PageHero surfaces (Saved, Itinerary, Together) consume it and must not
 * drift. Only the Discover home hero opts into the B6 treatment via
 * `density="compact"` (tighter padding, smaller title, no min-height, a
 * deliberate ring in both themes) plus an `aside` second column on
 * desktop; those two props switch the card to the new structure, and no
 * other caller passes them.
 */
export function HeroCard({
  image,
  title,
  lede,
  children,
  priority = false,
  accent,
  aside,
  asideCollapsed = false,
  density = 'default',
  imageClassName = 'object-cover object-right',
}: {
  image: string
  title: ReactNode
  lede?: ReactNode
  children?: ReactNode
  priority?: boolean
  /** Cut-out character placed over the hero photo: large at the right on
   * desktop, a smaller figure below the content on phones. In the compact
   * layout it sits at accent size beside the headline on phones and at
   * the bottom of the aside column on desktop. */
  accent?: { src: string; width: number; height: number }
  /** Desktop-only second column (rendered hidden below lg by the caller). */
  aside?: ReactNode
  /** The aside stepped aside (e.g. a quiet night): collapse its column so
   * the pitch takes the full width. The aside stays mounted. */
  asideCollapsed?: boolean
  density?: 'default' | 'compact'
  /** Focal framing for the hero photo; defaults to the right-anchored crop. */
  imageClassName?: string
}) {
  const compact = density === 'compact'
  const restructured = compact || !!aside
  return (
    <header className={`vp-hero-card relative overflow-hidden rounded-3xl bg-[#0c0f0e] text-white shadow-[var(--vp-shadow-lg)]${compact ? ' vp-hero-card--compact ring-1 ring-black/10 dark:ring-white/15' : ''}`}>
      <Image
        src={image}
        alt=""
        fill
        priority={priority}
        quality={75}
        sizes="(max-width: 768px) calc(100vw - 2rem), min(1712px, calc(100vw - 3rem))"
        className={imageClassName}
      />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-black via-black/78 to-black/20" />
      {!restructured ? (
        <>
          {accent ? (
            <Image
              src={accent.src}
              alt=""
              width={accent.width}
              height={accent.height}
              sizes="(min-width: 1024px) 181px, 109px"
              className="pointer-events-none absolute bottom-[20%] right-[20%] hidden h-[250px] w-auto lg:block"
            />
          ) : null}
          <div className="relative px-5 py-6 sm:px-8 sm:py-8">
            <h1 className="vp-hero-title max-w-[18ch] font-display font-extrabold tracking-tight">{title}</h1>
            {lede ? <div className="mt-3 max-w-xl text-sm leading-relaxed text-white/80 sm:text-lg">{lede}</div> : null}
            {children}
            {accent ? (
              <div className="relative mt-1 h-[150px] lg:hidden" aria-hidden>
                <Image src={accent.src} alt="" width={accent.width} height={accent.height} sizes="109px" className="absolute bottom-0 right-0 h-full w-auto" />
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <div className={`relative ${compact ? 'px-4 py-4 sm:px-8 sm:py-7' : 'px-5 py-6 sm:px-8 sm:py-8'}`}>
          <div className={aside ? `grid items-stretch gap-6 ${asideCollapsed ? '' : 'lg:grid-cols-[minmax(0,1fr)_21rem]'}` : undefined}>
            <div>
              <div className="flex items-start gap-2">
                <h1 className="vp-hero-title min-w-0 flex-1 font-display font-extrabold tracking-tight">{title}</h1>
                {accent ? (
                  <Image
                    src={accent.src}
                    alt=""
                    width={accent.width}
                    height={accent.height}
                    sizes="52px"
                    className="pointer-events-none h-[72px] w-auto shrink-0 lg:hidden"
                  />
                ) : null}
              </div>
              {lede ? <div className="mt-3 max-w-xl text-sm leading-relaxed text-white/80 sm:text-lg">{lede}</div> : null}
              {children}
            </div>
            {aside ? (
              <div className={asideCollapsed ? 'hidden' : 'relative hidden lg:block'}>
                {aside}
                {accent ? (
                  <Image
                    src={accent.src}
                    alt=""
                    width={accent.width}
                    height={accent.height}
                    sizes="107px"
                    className="pointer-events-none absolute bottom-1 right-2 h-[148px] w-auto"
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </header>
  )
}
