/**
 * A same-site path safe to use after sign-in.
 * Rejects absolute URLs, protocol-relative URLs and backslash tricks.
 * Also rejects whitespace and control characters anywhere in the value:
 * WHATWG URL parsing strips tab/LF/CR before parsing, which would
 * otherwise collapse a value like slash-TAB-slash-slash-host into a
 * protocol-relative URL pointing off-site.
 */
/** Login reads `next`. Older invoice links used `callbackUrl` for the same return path. */
export function requestedNext(next: string | null | undefined, callbackUrl: string | null | undefined): string | null {
  const value = (next ?? '').trim() || (callbackUrl ?? '').trim()
  return value || null
}

export function safeNextPath(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback
  const value = raw.trim()
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || value.includes('://')) return fallback
  if (value.length > 300 || /[\u0000-\u0020\u007f]/.test(value)) return fallback
  return value
}
