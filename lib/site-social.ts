/** Public profiles. The Organization sameAs graph uses this full list, in this order; the footer promotes a subset of it (FOOTER_SOCIAL, below). */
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
 * The footer promotes only the channels VibePeep actually posts to —
 * Instagram, TikTok and Threads, the three @vibe.peep accounts. The full
 * list above still backs the Organization sameAs graph; this is a display
 * subset of it, in the same order.
 */
export const FOOTER_SOCIAL = SITE_SOCIAL.filter(
  (item) => item.id === 'instagram' || item.id === 'tiktok' || item.id === 'threads',
)

/** schema.org Organization sameAs — every public profile, in list order. */
export const SITE_SAME_AS: readonly string[] = SITE_SOCIAL.map((item) => item.href)
