import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { sydneyToday } from '@/lib/event-store'
import { sydneyNow, toMinutes } from '@/lib/board'
import { areaGroupForPlace, CATEGORIES, conflictsWithMusicIntent, presentListing } from '@/lib/categories'
import { COMMUNITY_REDACTION_SELECT, hasStoredImage, titleHeldBack, publicAddressMatch, publicSearchWordsMatch, presentedSuburbMatches, publicVenueMatch, publicSearchWordsTruncated, redactCommunityPublic, stripCommunityGateFields, NOT_CANCELLED_STATUS_WHERE, escapeLikePattern } from '@/lib/community-shared'
import { boardCitiesFor, boardCityForPlace, CITY_NAMES } from '@/lib/cities'
import { interpretQuery, keywordFreeFallbackAllowed, type AiFilters } from '@/lib/ai-search-parse'
import { askCandidateTake, askDateBounds, askNotEndedTodayWhere, askPublicVisibilityAnd, askTextWhere, priceWhere, shouldFilterCategory } from '@/lib/ai-search-query'
import { applyHints } from '@/lib/search-hints'
import { broadenedRowQualifies, isTopicWord, keywordMiss, matchedWordCount, rankAskRows, rowMatchesWords, ASK_LIMIT } from '@/lib/ai-search-rank'
import { isLgbtiTerm } from '@/lib/search-fold'
import { isPaidListing } from '@/lib/quality'
import { nearestCity } from '@/lib/travel'
import { completeJson, llmConfigured } from '@/lib/llm'
import { AI_SEARCH_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { aiSearchBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'
export type { AiFilters }

const CAT_NAMES = CATEGORIES.map((c) => c.name)

function clockMinute(mins: number): string {
  const clamped = Math.max(0, Math.min(mins, 23 * 60 + 59))
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`
}

const clean = (s: unknown, n = 40) => (typeof s === 'string' ? s.replace(/[^\p{L}\p{N} '&-]/gu, '').trim().slice(0, n) : '')

async function aiParse(q: string, today: string, city: string) {
  if (!llmConfigured()) return null
  const dow = new Date(`${today}T00:00:00Z`).toLocaleDateString('en-AU', { weekday: 'long', timeZone: 'UTC' })
  const system = `You are Ask VibePeep, the friend who knows what's on. Reply with JSON filters only. Never chat, and never invent a vibe the person did not ask for.
You turn an event-search request into JSON filters for an Australian events site. Today is ${dow} ${today}${city ? ` and the user is browsing ${city}` : ''}.
Return ONLY JSON: {"dateFrom":"YYYY-MM-DD","dateTo":"YYYY-MM-DD","category":one of ${JSON.stringify(CAT_NAMES)} or "","isFree":bool,"maxPrice":number|null,"lgbtiq":bool,"timeOfDay":"morning"|"afternoon"|"evening"|"any","suburb":string,"city":one of ${JSON.stringify(CITY_NAMES)} or "","keywords":[up to 3 short search words such as a genre, artist, venue or activity]}.
Categories and their sub-types: ${CATEGORIES.map((c) => `${c.name} (${c.subTags.join(', ')})`).join('; ')}. Pick a category only when the request names one. Keep the topic words (market, comedy, opera, hip hop) in keywords. Do not turn "markets" into category Community.
Rules: "this weekend" = the current or coming Saturday and Sunday (if today is Saturday, it is today and tomorrow); "this week" = today through the next 6 days, not a fortnight; "tonight" = today with evening; no date mentioned = today to 13 days ahead. For LGBTIQ+, queer, gay, pride or lesbian requests set lgbtiq true and do not also require the literal word as a keyword. A named year (2027) is 1 January through 31 December of that year. A named month and year (January 2027) is that whole month. Words like "upcoming" do not replace a named year. If the user names a city (${CITY_NAMES.join(', ')}), set "city" to that exact name. Set timeOfDay only if the user mentions a time of day. Only set suburb if a suburb/area is named. Do not invent anything the user did not ask for. Keywords must come from the request, must not repeat the category name, the year, or the city, and leave out generic words (event, things, fun, upcoming).`
  try {
    return await completeJson({
      messages: [{ role: 'system', content: system }, { role: 'user', content: q }],
      temperature: 0,
      maxOutputTokens: 300,
      timeoutMs: 12000,
    })
  } catch (e: any) {
    console.error('ai-search parse failed', e?.message)
    return null
  }
}

function lowestPrice(isFree: boolean, priceMin: number | null, price: string | null): number | null {
  if (isFree) return 0
  if (priceMin != null) return priceMin
  const nums = (price?.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
  return nums.length ? Math.min(...nums) : null
}

export async function POST(req: NextRequest) {
  // F-06 (Phase 2 Job 4): per-IP limit before the LLM call below — a person
  // refining a search sends a handful of queries a minute; 30 bounds a
  // script at 30 LLM calls a minute per address (lib/public-rate-limit).
  const limit = await takePublicIpLimit(req, 'ai-search', [{ limit: AI_SEARCH_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many searches in a short time. Give it a moment, then try again.', limit.retryAfterSec)
  try {
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(aiSearchBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const body = parsedBody.data
    const q = String(body?.q ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    const city = CITY_NAMES.includes(body?.city) ? body.city : ''
    const hints = body?.hints && typeof body.hints === 'object' ? body.hints : null
    const hasHints = !!hints && ['when', 'budget', 'category', 'area'].some((k) => typeof hints[k] === 'string' && hints[k].trim())
    const chipPrice = Number(body?.maxPrice)
    const chipTag = clean(body?.subTag, 40)
    if (q.length < 2 && !hasHints && !(chipPrice > 0)) return NextResponse.json({ error: 'Tell us what you feel like doing' }, { status: 400 })

    const today = sydneyToday().toISOString().slice(0, 10)
    const parsed = q.length >= 2 ? await aiParse(q, today, city) : null
    const filters = applyHints(interpretQuery(q, today, parsed), hints, today)
    if (Number.isFinite(chipPrice) && chipPrice > 0) filters.maxPrice = Math.min(chipPrice, 2000)
    if (chipTag) filters.subTag = chipTag
    const uncoveredPlace = filters.uncoveredPlace ?? ''
    const pastIntent = filters.pastIntent === true
    const lat = Number(body?.lat)
    const lng = Number(body?.lng)
    let searchCity = filters.city || city
    if (filters.nearMe && !filters.city) {
      const located = Number.isFinite(lat) && Number.isFinite(lng) ? nearestCity(lat, lng) : null
      if (!located) {
        // "Nearby" riding on a topic the board can answer ("markets in
        // the morning followed by lunch nearby") is not a location
        // request: answer it for the board city instead of returning an
        // empty needs-location response. A bare "near me" with nothing
        // to search for still asks for the location, as before — and so
        // does a filter-only ask ("free events near me", "tonight near
        // me"): a price or a time window is not a topic, and silently
        // substituting the board city for an explicit location request
        // would answer a different question than the one asked.
        const hasTopic = !!(
          filters.keywords.length || filters.category || filters.subTag || filters.suburb || filters.lgbtiq
        )
        if (!hasTopic) {
          return NextResponse.json({ filters, ai: !!parsed, relaxed: false, total: 0, results: [], keywordMiss: null, needsLocation: true, uncoveredPlace, pastIntent, degraded: false, noSignal: false, searchWordsTruncated: publicSearchWordsTruncated(q) || filters.keywords.some((w) => publicSearchWordsTruncated(w)) })
        }
        filters.nearMe = false
      } else {
        searchCity = located
        filters.city = located
      }
    }

    // No-signal guard: the query had characters, but the parse found
    // nothing in them — no keywords, category, suburb, named city, price,
    // flag or non-default dates (an emoji-only ask is the shape that
    // lands here). Running the base query anyway would present the city
    // pool as a successful search; gibberish with no other signal stays
    // an empty result, as the drop-keywords fallback already assumes.
    // Picks from the UI (hints, chips) are signal too — they came from
    // the person's taps, not from the unparseable text.
    const defaultToDate = new Date(`${today}T00:00:00Z`)
    defaultToDate.setUTCDate(defaultToDate.getUTCDate() + 13)
    const hasSignal = !!(
      filters.keywords.length || filters.category || filters.suburb || filters.city ||
      filters.isFree || filters.paidOnly || filters.maxPrice != null || filters.lgbtiq ||
      filters.timeOfDay !== 'any' || filters.soon || filters.nearMe ||
      filters.dateFrom !== today || filters.dateTo !== defaultToDate.toISOString().slice(0, 10) ||
      uncoveredPlace || pastIntent || hasHints || chipPrice > 0 || chipTag
    )
    if (q.length >= 2 && !hasSignal) {
      const { noteAsk } = await import('@/lib/ops/ask-stats')
      await noteAsk(false)
      return NextResponse.json({ filters, ai: !!parsed, relaxed: false, total: 0, results: [], keywordMiss: null, noSignal: true, uncoveredPlace, pastIntent, degraded: false, searchWordsTruncated: publicSearchWordsTruncated(q) || filters.keywords.some((w) => publicSearchWordsTruncated(w)) })
    }

    const now = sydneyNow()

    const price = priceWhere(filters)
    // A suburb that names a folded-in place (Newcastle, Wollongong) is an area
    // focus, not text to scan for: narrow by the board's area group — the filed
    // city and the area's suburbs — the way boardWhere does. A contains scan
    // for the place name would miss its own suburbs (Hamilton, Dapto), whose
    // listings never have to say the place's name.
    const suburbGroup = filters.suburb && !CITY_NAMES.includes(filters.suburb) && boardCityForPlace(filters.suburb) === searchCity
      ? areaGroupForPlace(searchCity, filters.suburb)
      : undefined
    const suburbClause: Prisma.EventWhereInput | null = (() => {
      if (!filters.suburb) return null
      if (suburbGroup) {
        const or: Prisma.EventWhereInput[] = []
        if (suburbGroup.storedCities.length) or.push({ city: { in: suburbGroup.storedCities } })
        if (suburbGroup.suburbs.length) or.push({ suburb: { in: suburbGroup.suburbs, mode: 'insensitive' } })
        return or.length ? { OR: or } : null
      }
      if (/[%_\\]/.test(filters.suburb) || filters.suburb.trim().length > 80) return { id: '__no_suburb_match__' }
      return { OR: [{ suburb: { contains: escapeLikePattern(filters.suburb), mode: 'insensitive' as const } }, publicAddressMatch(filters.suburb), publicVenueMatch(filters.suburb)] }
    })()
    const narrowed: Prisma.EventWhereInput[] = [
      ...(price ? [price] : []),
      ...(filters.paidOnly ? [{ NOT: { OR: [{ price: { contains: 'free', mode: 'insensitive' as const } }, { priceMin: { lte: 0 } }] } }] : []),
      ...(suburbClause ? [suburbClause] : []),
    ]
    const musicIntent = filters.category === 'Music' || /\b(live music|gigs?|concerts?)\b/i.test(q)
    // A region board (Sydney, the NSW Coast) also carries its member cities'
    // events — Newcastle files under its own name but shows here, exactly as
    // boardWhere reads it. Single-city equality could never return them.
    const cityMembers = searchCity ? boardCitiesFor(searchCity) : []
    const base: Prisma.EventWhereInput = {
      date: askDateBounds(filters.dateFrom, filters.dateTo),
      duplicateOfId: null,
      ...(cityMembers.length > 1 ? { city: { in: cityMembers } } : searchCity ? { city: searchCity } : {}),
      ...(shouldFilterCategory(filters, q) ? { category: filters.category } : {}),
      // Only a chip-picked tag is a hard filter. A tag the parser inferred from the
      // person's words boosts in rankAskRows instead — stored tags are too patchy
      // for an inferred guess to gate on.
      ...(chipTag ? { subTags: { has: chipTag } } : {}),
      ...(filters.timeOfDay === 'morning' ? { time: { gte: '05:00', lt: '12:00' } } : {}),
      ...(filters.timeOfDay === 'afternoon' ? { time: { gte: '12:00', lt: '17:00' } } : {}),
      ...(filters.timeOfDay === 'evening' ? { time: { gte: '17:00' } } : {}),
      ...(filters.soon ? { time: { gte: clockMinute(now.minutes - 30), lte: clockMinute(now.minutes + 180) } } : {}),
      ...(filters.paidOnly ? { isFree: false } : {}),
      AND: [...narrowed, ...askPublicVisibilityAnd(), NOT_CANCELLED_STATUS_WHERE],
    }
    // The extra fields ride along for the board list row the sheet now
    // renders (P5): the row, the saved snapshot and the itinerary item
    // all read the same SavedEvent shape the board API returns.
    const select = {
      id: true, title: true, description: true, date: true, endDate: true, time: true, endTime: true, allDay: true, startsAt: true, endsAt: true, venueName: true, venueAddress: true, suburb: true, city: true, category: true, subTags: true,
      isLGBTI: true, isFree: true, price: true, priceMin: true, priceMax: true, ticketUrl: true, status: true, statusSource: true, source: true, seriesKey: true,
      imageUrl: true, latitude: true, longitude: true, lastVerifiedAt: true, updatedAt: true, views: true, organiserName: true, organiserUrl: true, ...COMMUNITY_REDACTION_SELECT, _count: { select: { savedBy: true, attendees: true } },
    } as const
    const focusMusic = <T extends { title: string; description?: string | null; category: string; subTags?: string[] | null }>(list: T[]) => {
      if (!musicIntent) return list
      return list.filter((e) => e.category === 'Music' && !conflictsWithMusicIntent(e.title, e.description ?? '', e.subTags ?? []))
    }

    // Search-oracle hold on every arm (RED #790 H2): presented
    // rows only — a keyword/suburb word that matched raw
    // school title/description/venue/address in SQL but is in
    // no presented field drops the row, genre and keyword-free
    // arms included.
    const oracleHold = <T extends Parameters<typeof publicSearchWordsMatch>[0]>(list: T[], words: string[]) => {
      return list.filter((row) => publicSearchWordsMatch(row, words)
        && (!filters.suburb || !!suburbGroup || presentedSuburbMatches(row, filters.suburb)))
    }
    // A timed-out or failed query is not a genuine no-match: run()
    // still returns [], but the response says it was degraded so the
    // client can own the failure instead of reporting "nothing matches".
    let degraded = false
    const run = async (where: Prisma.EventWhereInput, takeScale = 1) => {
      // The ended-today condition is part of the SQL, before the take:
      // the candidate set is earliest-first, so the post-filter below
      // dropping today's finished rows in memory lets a broad ask spend
      // its whole take on this morning's events and zero out by evening.
      // The post-filter stays as a backstop — a no-op for admitted rows.
      const live: Prisma.EventWhereInput = { AND: [where, askNotEndedTodayWhere(today, now.minutes)] }
      const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('statement_timeout', '4000', true)`
        return tx.event.findMany({ where: live, select, take: Math.min(askCandidateTake(filters.dateFrom, filters.dateTo) * takeScale, 500), orderBy: [{ date: 'asc' }, { time: 'asc' }] })
      }, { timeout: 6000 }).catch((err) => {
        degraded = true
        console.error('ai-search query timed out or failed', err instanceof Error ? err.message : err)
        return [] as Awaited<ReturnType<typeof prisma.event.findMany>>
      })
      return rows.filter((e) => {
        // The board's R-45 hold (B7) applies here too, through the same
        // shared predicate shapeBoard uses — private and institutional
        // gatherings (a Year 6 graduation dinner) are not public answers,
        // whichever surface asks. Applied to every pass, including the
        // keyword-free pool, because it sits inside run().
        if (titleHeldBack(e.title)) return false
        const mins = toMinutes(e.time)
        if (e.date.toISOString().slice(0, 10) === today && mins !== null && mins < now.minutes - 60) return false
        if (filters.soon && (mins === null || mins < now.minutes - 30 || mins > now.minutes + 180)) return false
        if (filters.timeOfDay === 'morning' && (mins === null || mins >= 12 * 60)) return false
        if (filters.timeOfDay === 'afternoon' && (mins === null || mins < 12 * 60 || mins >= 17 * 60)) return false
        if (filters.timeOfDay === 'evening' && (mins === null || mins < 17 * 60)) return false
        if (filters.isFree && isPaidListing(e)) return false
        if (filters.maxPrice != null) {
          const p = lowestPrice(e.isFree, e.priceMin, e.price)
          if (p === null || p > filters.maxPrice) return false
        }
        return true
      })
    }

    const load = async (words: string[], mode: 'and' | 'or' = 'and') => {
      const text = askTextWhere(words, filters.lgbtiq, mode)
      const where = Object.keys(text).length ? { AND: [base, text] } : base
      // Multi-word passes fetch with headroom: the whole-word hold below
      // discards substring rows after the take, so a take-sized pool of
      // "Marketing" courses could still crowd the topic's own rows out
      // of the candidate set before the hold ever sees them.
      // Over-fetch headroom (RED 797 M-b): description SQL is a
      // pre-filter and the oracle hold judges presented rows in
      // JS, so held rows must not starve the candidate pool.
      const presented = oracleHold((await run(where, words.length >= 2 ? 3 : 2)).map((e) => presentListing(redactCommunityPublic(e))), words)
      // The SQL scan is substring-based; the ranker is whole-word. Hold
      // the strict pass to the ranker's test, so "Marketing" cannot
      // impersonate "market" — substring rows used to satisfy the AND,
      // spend the candidate budget and fill the result list while the
      // topic's own rows were never fetched. The broadened pass is held
      // to the floor version of the same test — at least one word must
      // whole-word match (or the row carries the LGBTIQ+ flag the widen
      // clause admitted it for) — so substring-only rows cannot spend
      // its budget either; rows passing the floor are partial by design
      // and the ranker tiers them.
      const held = mode === 'and'
        ? presented.filter((row) => rowMatchesWords(row, words))
        : presented.filter((row) => matchedWordCount(row, words.map((w) => w.toLowerCase())) >= 1 || row.isLGBTI === true || !words.some((w) => !isLgbtiTerm(w)))
      return focusMusic(held)
    }
    let rows = await load(filters.keywords)
    // Genre retrieval: the parser files a named genre under subTag
    // ('Jazz', 'Hip Hop'), but the keyword passes only ever scan text
    // and tag forms of the person's words, so a listing filed under
    // the genre whose own text never repeats the word — a quintet
    // billed by name — is invisible to them. Fetch the filed rows
    // directly, hold them to still carrying the tag after presentation
    // refines it (the same tags the ranker reads), and merge them into
    // the strict set; the ranker's genre tier puts them first.
    const genreTag = filters.subTag
    if (genreTag) {
      const taggedWhere: Prisma.EventWhereInput = { AND: [base, { subTags: { has: genreTag } }] }
      const tagged = focusMusic(
        oracleHold((await run(taggedWhere))
          .map((e) => presentListing(redactCommunityPublic(e))), [])
          .filter((row) => (row.subTags ?? []).some((tag) => tag.toLowerCase() === genreTag.toLowerCase())),
      )
      if (tagged.length) {
        const seen = new Set(rows.map((row) => row.id))
        rows = [...tagged.filter((row) => !seen.has(row.id)), ...rows]
      }
    }
    let relaxed = false
    // Broadened pass: OR-tiered retrieval. When the strict AND of every
    // word finds almost nothing, fetch rows matching ANY of the person's
    // words and let the ranker sort them — full matches first, then
    // partials by topic-weighted words matched. The old pass rescued a
    // single word chosen by length, which rescued the glue instead of
    // the topic: "followed" (8) over "market" (6), "central" (7) over
    // "food"/"truck", "class" (5) over "yoga" (4). Music queries broaden
    // too: the strict AND is exactly what zeroes gig and concert asks
    // ("classical concerts and theatre"). focusMusic still narrows them.
    let broadenedIds = new Set<string>()
    if (rows.length < 3 && filters.keywords.length >= 2) {
      // Broadened rows must cover the ask — its topic word, or at least
      // two of its words (broadenedRowQualifies). A one-generic-word
      // match is how "underwater basket weaving" came back with arts
      // listings that merely say "weaving": rescued noise, presented
      // under the near-miss note.
      const extra = (await load(filters.keywords, 'or')).filter((row) => broadenedRowQualifies(row, filters.keywords, filters.lgbtiq))
      const seen = new Set(rows.map((row) => row.id))
      broadenedIds = new Set(extra.filter((row) => !seen.has(row.id)).map((row) => row.id))
      rows = [...rows, ...extra.filter((row) => !seen.has(row.id))]
      relaxed = broadenedIds.size > 0
    }
    // Keyword-free last resort: the strict and broadened passes found
    // nothing, so drop the words and rank everything the base filters
    // admit — the ranker still tiers by the person's words, so only
    // listings matching at least one word somewhere surface, and
    // focusMusic still narrows a music ask. This pass used to require
    // keywordRelaxAllowed AND an empty keyword list, which that guard
    // itself forbids, so it could never fire for any query. The base
    // pass is capped by askCandidateTake, so on a big board its pool is
    // the soonest listings in the filtered set. A recognised topic word
    // is itself the signal that opens this gate: a sentence built around
    // a catalogue topic (markets, yoga, comedy) is not gibberish, even
    // when it carries no other filter.
    let keywordFreePool: typeof rows = []
    if (!rows.length && (keywordFreeFallbackAllowed(filters) || filters.keywords.some((word) => isTopicWord(word)))) {
      // The same coverage gate as the broadened pass: without it, this
      // pool would resurrect the very rows the gate just rejected —
      // one-generic-word matches under the near-miss note — whenever a
      // query carries both a topic word and an incidental filter
      // signal. Keyword-free and single-word asks are unaffected.
      const pool = oracleHold((await run(base)).map((e) => presentListing(redactCommunityPublic(e))), [])
      rows = focusMusic(filters.keywords.length >= 2 ? pool.filter((row) => broadenedRowQualifies(row, filters.keywords, filters.lgbtiq)) : pool)
      keywordFreePool = rows
      relaxed = rows.length > 0
    }

    let matched = rankAskRows(rows, { ...filters, city: searchCity }, Math.max(rows.length, 1))
    // Graceful fallback: the keyword-free pool is in hand, but every
    // row in it matched none of the person's words, so the ranker
    // tiered them all out and the ask would report an empty night that
    // has events — a junk keyword ("asdf on Friday night") or a genre
    // with nothing on that night ("classical on Friday night"). The
    // words failed, not the night: answer with the pool ranked by the
    // base relevance (category, popularity, start time) under the
    // near-miss flag, which is what the keyword-free pass exists for.
    // Signal-less gibberish never reaches here (the noSignal guard
    // returned earlier), and the broadened coverage gate above has
    // already kept rescued noise out of this pool.
    if (!matched.length && keywordFreePool.length) {
      const baseRanked = rankAskRows(keywordFreePool, { ...filters, keywords: [], city: searchCity }, Math.max(keywordFreePool.length, 1))
      if (baseRanked.length) {
        matched = baseRanked
        relaxed = true
      }
    }
    // If every pass came back empty-handed, nothing was broadened into:
    // the response must not claim a near-miss over an empty list. The
    // same honesty applies when the broadened pass contributed rows but
    // none of them survived ranking — the note describes the results
    // actually shown, not the pool that was fetched.
    if (!matched.length) relaxed = false
    if (relaxed && broadenedIds.size && !matched.some((row) => broadenedIds.has(row.id))) relaxed = false
    const { noteAsk } = await import('@/lib/ops/ask-stats')
    await noteAsk(!(degraded && matched.length === 0))

    const shown = matched.slice(0, ASK_LIMIT)
    // The fidelity signal (P5): the topic keyword, if any, that matched
    // nothing in the rows being shown — the sheet names it in plain
    // words ("No jazz in … — closest live music is below") instead of
    // leaving the reader to guess whether Ask heard the word at all.
    const miss = keywordMiss(shown, filters)

    return NextResponse.json({
      filters, ai: !!parsed, relaxed, keywordMiss: miss, searchCity, total: matched.length, uncoveredPlace, pastIntent, degraded, noSignal: false,
      searchWordsTruncated: publicSearchWordsTruncated(q) || filters.keywords.some((w) => publicSearchWordsTruncated(w)),
      results: shown.map((e) => ({
        id: e.id, title: e.title, description: e.description, date: e.date.toISOString().slice(0, 10),
        endDate: e.endDate ? e.endDate.toISOString().slice(0, 10) : null,
        time: e.time, endTime: e.endTime, allDay: e.allDay,
        startsAt: e.startsAt ? e.startsAt.toISOString() : null, endsAt: e.endsAt ? e.endsAt.toISOString() : null,
        venueName: e.venueName, venueAddress: e.venueAddress, suburb: e.suburb, city: e.city, category: e.category,
        subTags: e.subTags ?? [], isLGBTI: e.isLGBTI, isFree: e.isFree, price: e.price, priceMin: e.priceMin, priceMax: e.priceMax,
        ticketUrl: e.ticketUrl, status: e.status, ...(() => { const g = stripCommunityGateFields({ statusSource: e.statusSource, source: e.source, seriesKey: e.seriesKey }) as { statusSourceLabel?: string | null; seriesKey?: string | null }; return { statusSourceLabel: g.statusSourceLabel ?? null, seriesKey: g.seriesKey ?? null } })(),
        imageUrl: hasStoredImage(e.imageUrl) ? e.imageUrl!.trim() : null, latitude: e.latitude, longitude: e.longitude,
        lastVerifiedAt: e.lastVerifiedAt ? e.lastVerifiedAt.toISOString() : null,
        updatedAt: e.updatedAt ? e.updatedAt.toISOString() : undefined,
      })),
    })
  } catch (e: any) {
    console.error('ai-search error', e?.message)
    const { noteAsk } = await import('@/lib/ops/ask-stats')
    await noteAsk(false)
    return NextResponse.json({ error: 'Ask’s having a moment. Give it another go.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
