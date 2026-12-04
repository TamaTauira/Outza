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
 * The footer shows ALL seven channels, in site order — the full SITE_SOCIAL
 * set (owner direction 2026-12-04: "ensure all socials links are shown",
 * given at the footer slim-down approval; it supersedes the three-active-
 * channels subset approved earlier the same day, which had itself
 * superseded the 2026-12-03 full-set direction). The About hub's
 * "Follow us" section shows the same full set, and SITE_SAME_AS below
 * derives from it too, so the footer, the hub and the schema graph can
 * never drift apart.
 */
export const FOOTER_SOCIAL = SITE_SOCIAL

/** schema.org Organization sameAs — every public profile, in list order. */
export const SITE_SAME_AS: readonly string[] = SITE_SOCIAL.map((item) => item.href)
