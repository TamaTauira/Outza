import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized, forbidden } from '@/lib/session'
import { renderTemplate, type TemplateId, CATALOGUE_IDS } from '@/lib/email-catalogue'
import { adminEmailPreviewQuery, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (me.role !== 'ADMIN') return forbidden()
  const url = new URL(req.url)
  const parsed = parseSchema(adminEmailPreviewQuery, {
    id: url.searchParams.get('id') ?? undefined,
    format: url.searchParams.get('format') ?? undefined,
  })
  const id = (parsed.ok && parsed.data.id) || ''
  if (!CATALOGUE_IDS.includes(id as TemplateId)) return NextResponse.json({ error: 'Unknown template' }, { status: 404 })
  const mail = renderTemplate(id as TemplateId, undefined, { preview: true })
  const text = parsed.ok && parsed.data.format === 'text'
  return new NextResponse(text ? mail.text : mail.html, {
    headers: {
      'content-type': text ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8',
      'x-robots-tag': 'noindex, nofollow',
      'cache-control': 'no-store',
    },
  })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
