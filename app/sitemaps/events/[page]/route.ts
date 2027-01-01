import { eventsSitemapXml, xmlHeaders } from '@/lib/sitemap-data'
import { SITEMAP_MAX_PAGES } from '@/lib/sitemap-shared'
import { pageParam, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, ctx: { params: Promise<{ page: string }> }) {
  const { page: rawPage } = await ctx.params
  const parsedParam = parseSchema(pageParam, { page: rawPage })
  if (!parsedParam.ok) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })
  const page = parsedParam.data.page
  const n = Number(page.replace(/\.xml$/, ''))
  if (!Number.isInteger(n) || n < 1 || n > SITEMAP_MAX_PAGES) {
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } })
  }
  return new Response(await eventsSitemapXml(n), { headers: xmlHeaders() })
}
