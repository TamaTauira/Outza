/** Public profiles. The Organization sameAs graph uses this full list, in this order; the footer shows the same full list (FOOTER_SOCIAL, below). */
export const SITE_SOCIAL = [
  { id: 'instagram', label: 'Instagram', href: 'https://www.instagram.com/vibe.peep' },
  { id: 'tiktok', label: 'TikTok', href: 'https://www.tiktok.com/@vibe.peep' },
  { id: 'threads', label: 'Threads', href: 'https://www.threads.com/@vibe.peep' },
  { id: 'youtube', label: 'YouTube', href: 'https://www.youtube.com/@vibepeep' },
  { id: 'x', label: 'X', href: 'https://x.com/vibepeepau' },
  { id: 'facebook', label: 'Facebook', href: 'https://www.facebook.com/profile.php?id=61596638167228' },
  { id: 'linkedin', label: 'LinkedIn', href: 'https://www.linkedin.com/company/vibepeep' },
] as const

export type SocialId = (typeof SITE_SOCIAL)[number]['id']

/**
 * The footer shows every public profile, in site order — the full
 * SITE_SOCIAL list (owner direction 2026-12-03, reversing the B13
 * three-channel subset). The same list backs the Organization sameAs
 * graph, so the footer and the graph can never drift apart.
 */
export const FOOTER_SOCIAL = SITE_SOCIAL

/** schema.org Organization sameAs — every public profile, in list order. */
export const SITE_SAME_AS: readonly string[] = SITE_SOCIAL.map((item) => item.href)
