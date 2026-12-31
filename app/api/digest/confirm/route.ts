import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyDigestConfirm } from '@/lib/digest-capture'
import { parseBirthYear } from '@/lib/profile-shared'
import { isQaAccountEmail } from '@/lib/qa-account'

export const dynamic = 'force-dynamic'

/**
 * The deliberate tap that completes the double opt-in (B3, R-02). The
 * signed link proves the person controls the inbox; the confirm page
 * asks for one explicit tap before posting here, so a mail client's
 * link preview can never enrol anyone.
 *
 * Enrolment is for event-goers: a promoter account is not enrolled (its
 * own reports are its email), and QA addresses are never enrolled. The
 * digest's city is the confirmed city — the newsletter picks
 * preferredCities[0], so the confirmed city leads the list; that is the
 * edition the person asked for. With no account, nothing is created
 * here: the confirm page hands over to sign-up, where the digest
 * box starts unticked and enrolment takes the person's own tick.
 *
 * The link also carries the birth year declared at the capture form
 * (Children's Code P0, P0-PLAN §1.3). When the account has no year of
 * its own, the declared year is stored on it at enrolment — that is
 * what lets the digest's child-grade treatment (and the send-list
 * ascertainment rule) see this subscriber at all. An account's own
 * year is never overwritten by a funnel declaration.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const confirmed = verifyDigestConfirm(body)
  if (!confirmed) {
    return NextResponse.json({ error: 'This confirmation link is invalid or has expired.' }, { status: 400 })
  }
  const user = await prisma.user.findUnique({
    where: { email: confirmed.email },
    select: { id: true, role: true, homeCity: true, preferredCities: true, birthYear: true },
  })
  if (!user) return NextResponse.json({ ok: true, account: false, enrolled: false, city: confirmed.city })
  if (user.role !== 'CONSUMER' || isQaAccountEmail(confirmed.email)) {
    return NextResponse.json({ ok: true, account: true, enrolled: false, city: confirmed.city })
  }
  const preferredCities = [confirmed.city, ...user.preferredCities.filter((c) => c !== confirmed.city)]
  // The declared year was validated at the subscribe door and rides
  // inside the signature; re-validate before storing anyway, and store
  // only into an empty field — a failed re-validation enrols without
  // storing, leaving the account unascertained (and therefore unsent
  // to) until it declares at the age step.
  const declared = parseBirthYear(confirmed.birthYear)
  // The store is conditional in the write itself, not just on the
  // snapshot read above: a declaration the owner makes at the age
  // step (or in About you) in the same moment must never be
  // overwritten by this funnel year (red review M2). updateMany with
  // birthYear: null in the where makes the store a no-op if a year
  // has landed since the read.
  if (user.birthYear == null && declared.year != null) {
    await prisma.user.updateMany({
      where: { id: user.id, birthYear: null },
      data: { birthYear: declared.year },
    })
  }
  await prisma.user.update({
    where: { id: user.id },
    data: {
      emailOptIn: true,
      preferredCities,
    },
  })
  return NextResponse.json({ ok: true, account: true, enrolled: true, city: confirmed.city })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
