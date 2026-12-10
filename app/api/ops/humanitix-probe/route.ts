import { NextResponse } from 'next/server'
import {
  humanitixAuShardUrls,
  humanitixEventUrlsFromShard,
  humanitixListingsFromJson,
  orderHumanitixUrls,
} from '@/lib/humanitix-refresh'

export const dynamic = 'force-dynamic'

/**
 * TEMPORARY diagnostic probe (fix/humanitix-probe branch only — never merge).
 * Fetches live Humanitix event pages from the Vercel runtime with the exact
 * headers the refresh cron uses, and reports what comes back. Also rebuilds
 * the production sitemap ordering from inside the runtime, so the cursor
 * indices can be compared with the production run's. Read-only; no writes.
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const SITEMAP_INDEX = 'https://events.humanitix.com/sitemaps/sitemap.xml'

// Slugs at the production cursor (firstMiss 15827 in the 04:08Z run) plus a control.
const SLUGS = [
  'home-in-place-tenant-merryfest-events-2026',
  'muay-thai-for-women-monday-maribyrnong-girls-can-week-2026',
  'guided-forest-therapy-walk-geelong-botanic-gardens',
  'ball-drop-2027',
]

type Probe = {
  status: number | null
  bytes: number | null
  head: string | null
  error: string | null
  listings?: number
  firstTitle?: string | null
  hasEventJsonSchema?: boolean
  hasKitStart?: boolean
}

async function probe(url: string, headers: Record<string, string>, parse: boolean): Promise<Probe> {
  try {
    const res = await fetch(url, { headers, redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(20_000) })
    const body = await res.text()
    const out: Probe = { status: res.status, bytes: body.length, head: body.slice(0, 160), error: null }
    if (parse) {
      const listings = humanitixListingsFromJson(body)
      out.listings = listings.length
      out.firstTitle = listings[0]?.title ?? null
    } else {
      out.hasEventJsonSchema = body.includes('eventJsonSchema')
      out.hasKitStart = body.includes('kit.start')
    }
    return out
  } catch (err) {
    return { status: null, bytes: null, head: null, error: err instanceof Error ? err.message : String(err) }
  }
}

function sydneyToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

export async function GET() {
  const results = []
  for (const slug of SLUGS) {
    const base = `https://events.humanitix.com/${slug}`
    const dataJson = await probe(`${base}/__data.json`, { 'User-Agent': UA, Accept: 'application/json,application/xml,text/html;q=0.9' }, true)
    const dataJsonInvalidated = await probe(`${base}/__data.json`, { 'User-Agent': UA, Accept: 'application/json,application/xml,text/html;q=0.9', 'x-sveltekit-invalidated': '01' }, true)
    const html = await probe(base, { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }, false)
    results.push({ slug, dataJson, dataJsonInvalidated, html })
  }

  // Rebuild the production sitemap ordering from inside the runtime.
  const today = sydneyToday()
  const sitemap: { total: number; ordered: number; aroundCursor: { index: number; url: string; listings: number | null; status: number | null }[]; error: string | null } = {
    total: 0,
    ordered: 0,
    aroundCursor: [],
    error: null,
  }
  try {
    const indexRes = await fetch(SITEMAP_INDEX, { headers: { 'User-Agent': UA }, redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(20_000) })
    const indexBody = await indexRes.text()
    const shards = humanitixAuShardUrls(indexBody)
    const urls: string[] = []
    for (const shard of shards) {
      const xmlRes = await fetch(shard, { headers: { 'User-Agent': UA }, redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(20_000) })
      const xml = await xmlRes.text()
      urls.push(...humanitixEventUrlsFromShard(xml))
    }
    sitemap.total = urls.length
    const ordered = orderHumanitixUrls(urls, today)
    sitemap.ordered = ordered.length
    for (let i = 15820; i <= 15838 && i < ordered.length; i++) {
      const url = ordered[i]
      const row = await probe(`${url}/__data.json`, { 'User-Agent': UA, Accept: 'application/json,application/xml,text/html;q=0.9' }, true)
      sitemap.aroundCursor.push({ index: i, url, listings: row.listings ?? null, status: row.status })
    }
  } catch (err) {
    sitemap.error = err instanceof Error ? err.message : String(err)
  }

  return NextResponse.json({ at: new Date().toISOString(), region: process.env.VERCEL_REGION ?? null, today, results, sitemap })
}
