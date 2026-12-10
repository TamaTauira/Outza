import { NextResponse } from 'next/server'
import { humanitixListingsFromJson } from '@/lib/humanitix-refresh'

export const dynamic = 'force-dynamic'

/**
 * TEMPORARY diagnostic probe (fix/humanitix-probe branch only — never merge).
 * Fetches live Humanitix event pages from the Vercel runtime with the exact
 * headers the refresh cron uses, and reports what comes back: the
 * __data.json payload shape, the same request with the SvelteKit
 * invalidated header, and the plain HTML page. Read-only; no writes.
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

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

export async function GET() {
  const results = []
  for (const slug of SLUGS) {
    const base = `https://events.humanitix.com/${slug}`
    const dataJson = await probe(`${base}/__data.json`, { 'User-Agent': UA, Accept: 'application/json,application/xml,text/html;q=0.9' }, true)
    const dataJsonInvalidated = await probe(`${base}/__data.json`, { 'User-Agent': UA, Accept: 'application/json,application/xml,text/html;q=0.9', 'x-sveltekit-invalidated': '01' }, true)
    const html = await probe(base, { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }, false)
    results.push({ slug, dataJson, dataJsonInvalidated, html })
  }
  return NextResponse.json({ at: new Date().toISOString(), region: process.env.VERCEL_REGION ?? null, results })
}
