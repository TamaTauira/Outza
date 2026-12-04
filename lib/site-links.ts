import { boardDisplayName, CITIES } from '@/lib/cities'
import { navItem } from '@/lib/nav'
import { cityPath } from '@/lib/seo'

export type SiteLink = { href: string; label: string }

/** Shared site link lists. Since the 2026-12-04 footer slim-down these lists
 * no longer describe the rendered footer — the slim footer carries only its
 * handful of links (see components/site-footer.tsx) — they are the shared
 * source the About hub sections and the sitemap draw from. */
export const EXPLORE_LINKS: SiteLink[] = [
  { href: '/together', label: 'Together' },
  { href: navItem('local').href ?? '/local', label: 'Local' },
  { href: '/how-listings-work', label: 'How listings work' },
]

export const COMPANY_LINKS: SiteLink[] = [
  { href: '/about', label: 'About' },
  { href: '/contact', label: 'Contact' },
  { href: '/faq', label: 'FAQ' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/promoters', label: 'For promoters' },
  { href: '/refunds', label: 'Refunds' },
]

export const LEGAL_LINKS: SiteLink[] = [
  { href: '/terms', label: 'Terms' },
  { href: '/terms/promoters', label: 'Promoter terms' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/disclaimer', label: 'Disclaimer' },
  { href: '/legal/archive', label: 'Earlier versions' },
  { href: '/accessibility', label: 'Accessibility' },
  { href: '/attributions', label: 'Data sources' },
]

export const FOOTER_CITY_LINKS: SiteLink[] = CITIES.map((city) => ({
  href: cityPath(city),
  label: boardDisplayName(city.name),
}))

export const SITE_DISCLAIMER =
  'VibePeep is an independent listings guide — information only, no warranties.'

/**
 * Every static path the sitemap publishes from these shared lists,
 * independent of what the rendered footer shows. City guides and the
 * home page are added by the sitemap separately.
 */
export function sitemapPaths(): string[] {
  return [...EXPLORE_LINKS, ...COMPANY_LINKS, ...LEGAL_LINKS, ...FOOTER_CITY_LINKS].map((link) => link.href)
}

/** Legacy name kept for the sitemap's existing import — same path set as sitemapPaths(). */
export function footerPaths(): string[] {
  return sitemapPaths()
}
