import { lookup } from 'dns/promises'
import { isIP } from 'net'

/**
 * Shared server-side fetch guard (SSRF) — Phase 2, F-02/F-03.
 *
 * Modelled on the proven guard in lib/local-extract.ts (readPage): resolve
 * ALL addresses for a host before fetching, reject private / loopback /
 * link-local / CGNAT / reserved addresses, and re-validate every redirect
 * hop instead of trusting `redirect: 'follow'`. Every server-side fetch of
 * a stored or user-influenced URL (image pipeline, display store, image
 * discovery, the /api/nl/img proxy path) goes through here so the policy
 * lives in exactly one place.
 *
 * How it works:
 *  - Validation happens in this module, immediately before each fetch:
 *    scheme allowlist (per call site — see `schemes`), no credentials in
 *    the URL, no localhost / .local / .internal / metadata hostnames,
 *    literal IPs checked directly, hostnames resolved with
 *    dns.lookup({ all: true }) and rejected when ANY answer is
 *    non-public, and resolution failure fails closed.
 *  - Redirects are followed manually (301/302/303/307/308, capped): the
 *    Location of every hop is resolved against the current URL and put
 *    through the full validation above before it is fetched. A chain that
 *    starts public and bounces to a private address is rejected at that
 *    hop, and the private target is never requested.
 *
 * TOCTOU / DNS-rebinding posture, stated honestly: validation resolves a
 * hostname and the fetch then resolves it again — Node's fetch offers no
 * supported way to pin the connection to the exact addresses that were
 * validated while keeping SNI / certificate verification for the original
 * hostname. A rebinding attacker with a very short TTL could in theory
 * flip a hostname's answer in the window between the check and the
 * connect. What this guard does close: the stored-URL, redirect-to-
 * internal and stable-private-resolution attacks in F-02/F-03, because the
 * check runs immediately before every hop's fetch (not once, minutes
 * earlier, at save time) and any answer set containing a non-public
 * address is refused outright.
 */

export class SafeFetchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SafeFetchError'
  }
}

/** Resolves a hostname to all of its addresses (A and AAAA). Injectable for tests. */
export type SafeFetchLookup = (hostname: string) => Promise<string[]>
/** The fetch implementation to use. Injectable for tests; defaults to the global fetch, read at call time. */
export type SafeFetchFn = (url: URL, init: RequestInit) => Promise<Response>

const defaultLookup: SafeFetchLookup = async (hostname) => {
  const answers = await lookup(hostname, { all: true })
  return answers.map((a) => a.address)
}

let lookupOverride: SafeFetchLookup | null = null
/**
 * Test seam only: replaces the DNS lookup used by the default resolver, so
 * tests that stub `globalThis.fetch` (the repo's usual pattern, e.g.
 * lib/newsletter/images.test.ts) can also stub resolution for hosts that
 * do not exist in public DNS. Production code never calls this; passing
 * `lookupFn` to safeFetch / assertPublicFetchUrl is the preferred seam
 * where a call site is written for it.
 */
export function setSafeFetchLookupForTests(fn: SafeFetchLookup | null): void {
  lookupOverride = fn
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = parts as [number, number, number, number]
  if (a === 0) return true // 0.0.0.0/8 "this host on this network"
  if (a === 10) return true // private
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local (incl. cloud metadata 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // private 172.16.0.0/12
  if (a === 192 && b === 168) return true // private
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT shared address space 100.64.0.0/10
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true // 192.0.0.0/24 + TEST-NET-1 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && parts[2] === 100) return true // TEST-NET-2
  if (a === 203 && b === 0 && parts[2] === 113) return true // TEST-NET-3
  if (a >= 224) return true // multicast (224/4) and reserved (240/4, incl. 255.255.255.255)
  return false
}

function ipv4FromMappedTail(tail: string): string | null {
  if (tail.includes('.')) return isIP(tail) === 4 ? tail : null
  const groups = tail.split(':').filter(Boolean)
  if (groups.length !== 2) return null
  const hi = parseInt(groups[0]!, 16)
  const lo = parseInt(groups[1]!, 16)
  if (Number.isNaN(hi) || Number.isNaN(lo)) return null
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`
}

/**
 * True for loopback, link-local, private, CGNAT and reserved addresses —
 * anything a server-side fetch must never be aimed at. Unparseable input
 * fails closed (returns true). Extends the local-extract list with the
 * remaining reserved/documentation ranges and IPv6 forms (unique-local,
 * link-local, multicast, IPv4-mapped).
 */
export function isPrivateAddress(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, '').toLowerCase()
  const kind = isIP(ip)
  if (kind === 4) return isPrivateIpv4(ip)
  if (kind !== 6) return true
  if (ip === '::' || ip === '::1') return true // unspecified + loopback
  if (ip.startsWith('::ffff:')) {
    const v4 = ipv4FromMappedTail(ip.slice('::ffff:'.length))
    return v4 ? isPrivateIpv4(v4) : true
  }
  if (ip.startsWith('::')) return true // remaining ::/96 space is reserved, not public unicast
  const first = parseInt(ip.split(':')[0] || '0', 16)
  if (Number.isNaN(first)) return true
  if (first >= 0xfe80 && first <= 0xfebf) return true // link-local fe80::/10
  if (first >= 0xfc00 && first <= 0xfdff) return true // unique-local fc00::/7
  if (first >= 0xff00) return true // multicast ff00::/8
  if (ip.startsWith('2001:db8:') || ip === '2001:db8::') return true // documentation 2001:db8::/32
  if (ip.startsWith('100:')) return true // discard-only 100::/64 (first hextet is 0x0100 = "100")
  return false
}

export interface PublicUrlOptions {
  /**
   * Scheme allowlist for this call site. Default: http and https — the
   * local-extract posture, kept for the image pipeline / display store /
   * discovery because stored source URLs legitimately include http.
   * Call sites that have always been https-only (the /api/nl/img path)
   * pass ['https:'] and keep that stricter policy.
   */
  schemes?: string[]
  /** DNS resolver override (tests). Defaults to dns.lookup({ all: true }). */
  lookupFn?: SafeFetchLookup
  /** Extra per-URL policy, applied to the initial URL and every redirect hop (e.g. the nl/img .svg block). Returning false rejects the URL. */
  extraCheck?: (url: URL) => boolean
}

const BLOCKED_HOST_SUFFIXES = ['.local', '.localhost', '.internal']

/**
 * Validates one URL for server-side fetching: scheme, credentials, blocked
 * hostnames, literal-IP ranges, and — for hostnames — a full DNS
 * resolution with every answer checked. Throws SafeFetchError on any
 * refusal (including resolution failure: fail closed). Returns the parsed
 * URL on success.
 */
export async function assertPublicFetchUrl(raw: string | URL, opts: PublicUrlOptions = {}): Promise<URL> {
  let u: URL
  try {
    u = raw instanceof URL ? new URL(raw.toString()) : new URL(raw)
  } catch {
    throw new SafeFetchError('invalid URL')
  }
  const schemes = opts.schemes ?? ['https:', 'http:']
  if (!schemes.includes(u.protocol)) throw new SafeFetchError(`blocked URL scheme: ${u.protocol}`)
  if (u.username || u.password) throw new SafeFetchError('blocked URL: credentials in URL')
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!host) throw new SafeFetchError('blocked URL: no host')
  if (host === 'localhost' || host === 'metadata.google.internal' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new SafeFetchError(`blocked host: ${host}`)
  }
  if (opts.extraCheck && !opts.extraCheck(u)) throw new SafeFetchError(`blocked URL: ${u.hostname}`)
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new SafeFetchError(`blocked address: ${host}`)
    return u
  }
  const lookupFn = opts.lookupFn ?? lookupOverride ?? defaultLookup
  let addresses: string[]
  try {
    addresses = await lookupFn(host)
  } catch {
    throw new SafeFetchError(`could not resolve host: ${host}`)
  }
  if (!addresses.length) throw new SafeFetchError(`could not resolve host: ${host}`)
  const bad = addresses.find((a) => isPrivateAddress(a))
  if (bad) throw new SafeFetchError(`host ${host} resolves to a non-public address: ${bad}`)
  return u
}

export interface SafeFetchOptions extends RequestInit, PublicUrlOptions {
  /** Fetch implementation override (tests). Defaults to the global fetch, read at call time so the repo's globalThis.fetch stubs apply. */
  fetchFn?: SafeFetchFn
  /** Maximum redirect hops to follow. Default 5. */
  maxRedirects?: number
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * fetch() with the SSRF guard applied to the initial URL and to every
 * redirect hop. Redirects are handled manually precisely so each hop can
 * be re-validated before it is requested; the response returned is the
 * final hop's, with `res.url` naming that hop (as with redirect:'follow').
 * Size caps and timeouts stay with the callers: pass `signal` for the
 * timeout and enforce byte limits on the returned body, exactly as the
 * previous per-site download() helpers did.
 */
export async function safeFetch(raw: string | URL, options: SafeFetchOptions = {}): Promise<Response> {
  const { schemes, lookupFn, extraCheck, fetchFn, maxRedirects = 5, ...init } = options
  const guardOpts: PublicUrlOptions = { schemes, lookupFn, extraCheck }
  const doFetch: SafeFetchFn = fetchFn ?? ((url, initArg) => fetch(url, initArg))
  let current = await assertPublicFetchUrl(raw, guardOpts)
  for (let hop = 0; ; hop++) {
    const res = await doFetch(current, { ...init, redirect: 'manual' })
    if (!REDIRECT_STATUSES.has(res.status)) return res
    const location = res.headers.get('location')
    if (!location) return res
    await res.body?.cancel().catch(() => {})
    if (hop >= maxRedirects) throw new SafeFetchError(`too many redirects (>${maxRedirects})`)
    let next: URL
    try {
      next = new URL(location, current)
    } catch {
      throw new SafeFetchError('invalid redirect location')
    }
    // Full re-validation of the landing URL — scheme, host and DNS — before it is fetched.
    current = await assertPublicFetchUrl(next, guardOpts)
  }
}
