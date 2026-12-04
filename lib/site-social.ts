/** Public profiles. The Organization sameAs graph uses this full list, in this order. */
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
 * The footer shows the three active channels only — Instagram, TikTok and
 * Threads, in site order (owner direction 2026-12-04, the footer slim-down
 * approval, superseding the 2026-12-03 full-set direction FOR THE FOOTER
 * ONLY). The full SITE_SOCIAL set still appears on the About hub's
 * "Follow us" section, and SITE_SAME_AS below still derives from the full
 * list, so the schema graph is untouched by the footer subset.
 */
export const FOOTER_SOCIAL = SITE_SOCIAL.filter(
  (item) => item.id === 'instagram' || item.id === 'tiktok' || item.id === 'threads',
)

/** schema.org Organization sameAs — every public profile, in list order. */
export const SITE_SAME_AS: readonly string[] = SITE_SOCIAL.map((item) => item.href)
