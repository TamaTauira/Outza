export const CANONICAL_SITE_URL: string
export const LEGACY_SITE_HOSTS: readonly string[]
export function resolveSiteUrl(env?: Record<string, string | undefined>): string
