import { hiddenFromPublic, type PublicSession } from '@/lib/listing-visibility'
import { isPastEvent } from '@/lib/seo'

export type Probe = { name: string; ok: boolean; detail: string }

/** A page probe gets 10s. A target slower than that is a failed check, not a hung run. */
export const PROBE_TIMEOUT_MS = 10_000
/** The Ask endpoint is LLM-backed, so it gets its own, slightly larger budget — still hard-bounded. */
export const ASK_PROBE_TIMEOUT_MS = 15_000
/**
 * The Sydney guide probe gets its own budget too. A cold generation of
 * that page is designed to run up to the page's own render deadline
 * (LANDING_RENDER_DEADLINE_MS, 30s): the gathers degrade at it rather
 * than fail, so a generation anywhere under it is the page working as
 * designed. At the generic 10s the probe failed every cold generation
 * the page went on to complete (17–19s observed across 2026-11-30's
 * hourly cycles, each logged by [guide-page] with its counts walk
 * inline), so the check cried fault hourly over successful renders.
 * The budget sits just above the page's own deadline: a generation
 * that overruns even that — the 2026-11-29 pathology, killed at the
 * platform cap — still fails here and still raises the fault.
 */
export const GUIDE_PROBE_TIMEOUT_MS = 35_000
/**
 * The sitemap index probe gets its own budget too. A cold index
 * build is a full catalogue scan (up to 12 sequential 10k-row
 * batches, each allowed a 25s statement timeout) behind a
 * 15-minute in-memory SWR cache and a CDN copy (s-maxage 300 +
 * stale-while-revalidate 3600): once both expire on a cold
 * instance, generation legitimately takes longer than the
 * generic 10s — 11.04s observed 2027-01-01, with hourly fault
 * alerts at 19:31 / 02:31 / 08:31 NZDT over generations that
 * went on to serve 200 with all 37 children healthy. Like the
 * guide probe, the budget sits above the designed cold time:
 * a generation that overruns even this — a scan batch hitting
 * its statement timeouts under saturation — still fails here
 * and still raises the fault.
 */
export const SITEMAP_PROBE_TIMEOUT_MS = 35_000

async function probe(name: string, url: string, fetchImpl: typeof fetch, expect: (res: Response, body: string) => boolean, init: RequestInit = {}, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<Probe> {
  try {
    const { headers, signal, ...rest } = init
    // The signal makes a real fetch give up and frees its connection. The race
    // below guarantees the probe still settles if a fetch implementation
    // ignores the signal, so one stuck target can never hold the whole run.
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const attempt: Promise<Probe> = (async () => {
      const res = await fetchImpl(url, {
        redirect: 'follow',
        ...rest,
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
        headers: { 'user-agent': 'VibePeep synthetic check', ...(headers as Record<string, string> | undefined) },
      })
      const body = await res.text()
      const ok = res.ok && expect(res, body)
      return { name, ok, detail: ok ? `${res.status}` : `${res.status} ${url}` }
    })()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<Probe>((resolve) => {
      timer = setTimeout(() => resolve({ name, ok: false, detail: `timed out after ${timeoutMs}ms` }), timeoutMs)
    })
    try {
      return await Promise.race([attempt, deadline])
    } finally {
      if (timer) clearTimeout(timer)
    }
  } catch (err) {
    // An abort from the probe's own timeout signal is a timeout, whatever the
    // fetch implementation calls it — keep the detail deterministic.
    const errName = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : ''
    if (errName === 'AbortError' || errName === 'TimeoutError') {
      return { name, ok: false, detail: `timed out after ${timeoutMs}ms` }
    }
    return { name, ok: false, detail: err instanceof Error ? err.message : 'fetch failed' }
  }
}

/** Home, a city, one event, Ask, the sitemap, and the share image. */
export async function runSyntheticChecks(opts: {
  origin: string
  eventPath: string | null
  fetchImpl?: typeof fetch
  probeTimeoutMs?: number
  askTimeoutMs?: number
  guideTimeoutMs?: number
  sitemapTimeoutMs?: number
}): Promise<Probe[]> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const probeTimeoutMs = opts.probeTimeoutMs ?? PROBE_TIMEOUT_MS
  const askTimeoutMs = opts.askTimeoutMs ?? ASK_PROBE_TIMEOUT_MS
  const guideTimeoutMs = opts.guideTimeoutMs ?? GUIDE_PROBE_TIMEOUT_MS
  const sitemapTimeoutMs = opts.sitemapTimeoutMs ?? SITEMAP_PROBE_TIMEOUT_MS
  const origin = opts.origin.replace(/\/$/, '')
  const checks = [
    probe('home', `${origin}/`, fetchImpl, (_res, body) => /vibepeep/i.test(body), {}, probeTimeoutMs),
    probe('sydney', `${origin}/sydney`, fetchImpl, (_res, body) => body.length > 200, {}, guideTimeoutMs),
    probe('sitemap', `${origin}/sitemap.xml`, fetchImpl, (_res, body) => /<sitemapindex|<urlset/i.test(body), {}, sitemapTimeoutMs),
    probe('og', `${origin}/og-image.png`, fetchImpl, (res) => /image\//i.test(res.headers.get('content-type') ?? ''), {}, probeTimeoutMs),
    probe('ask', `${origin}/api/ai-search`, fetchImpl, asyncExpect, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: 'jazz tonight in Sydney' }),
    }, askTimeoutMs),
  ]
  if (opts.eventPath) checks.splice(2, 0, probe('event', `${origin}${opts.eventPath}`, fetchImpl, (_res, body) => body.length > 200, {}, probeTimeoutMs))
  return Promise.all(checks)
}

function asyncExpect(_res: Response, body: string): boolean {
  try {
    const json = JSON.parse(body) as { error?: string; results?: unknown }
    return !json.error
  } catch {
    return false
  }
}

/**
 * First candidate that is still on. A finished listing keeps its page, but the
 * hourly check should open one that has not ended yet.
 */
export function pickPublicEvent<T extends PublicSession & { date: string | Date; city?: string | null }>(candidates: T[], now = new Date()): T | null {
  return candidates.find((ev) => !isPastEvent(ev, now) && !hiddenFromPublic(ev, now)) ?? null
}
