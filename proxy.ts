import { NextResponse, type NextRequest } from 'next/server'
import { bareEventId } from '@/lib/event-redirect'
import { crossOriginBlocked } from '@/lib/origin-check'

/**
 * 301 bare `/events/<id>` URLs onto `/events/<slug>-<id>`.
 * Slug URLs already contain a hyphen and skip the database.
 * A lookup failure falls through to the event page.
 *
 * The same proxy carries the RT-C25 cross-origin check for API
 * mutations (lib/origin-check.ts): a mutating /api request whose
 * Origin (or, failing that, Referer) names a different host than the
 * request's own is refused before any route handler runs.
 */
export async function proxy(request: NextRequest) {
  if (
    crossOriginBlocked({
      method: request.method,
      pathname: request.nextUrl.pathname,
      host: request.nextUrl.host,
      origin: request.headers.get('origin'),
      referer: request.headers.get('referer'),
    })
  ) {
    return NextResponse.json({ error: 'Cross-origin requests are not allowed.' }, { status: 403 })
  }
  const id = bareEventId(request.nextUrl.pathname)
  if (!id) return NextResponse.next()
  try {
    const { lookupBareEventRedirect } = await import('@/lib/event-redirect-server')
    const target = await lookupBareEventRedirect(id)
    if (!target) return NextResponse.next()
    const url = request.nextUrl.clone()
    url.pathname = target
    return NextResponse.redirect(url, 301)
  } catch (err) {
    console.error('event id redirect failed', err)
    return NextResponse.next()
  }
}

export const config = {
  matcher: ['/events/:id', '/api/:path*'],
}
