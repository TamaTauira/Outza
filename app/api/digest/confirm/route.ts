import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyDigestConfirm } from '@/lib/digest-capture'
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
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}))
  const confirmed = verifyDigestConfirm(body)
  if (!confirmed) {
    return NextResponse.json({ error: 'This confirmation link is invalid or has expired.' }, { status: 400 })
  }
  const user = await prisma.user.findUnique({
    where: { email: confirmed.email },
    select: { id: true, role: true, homeCity: true, preferredCities: true },
  })
  if (!user) return NextResponse.json({ ok: true, account: false, enrolled: false, city: confirmed.city })
  if (user.role !== 'CONSUMER' || isQaAccountEmail(confirmed.email)) {
    return NextResponse.json({ ok: true, account: true, enrolled: false, city: confirmed.city })
  }
  const preferredCities = [confirmed.city, ...user.preferredCities.filter((c) => c !== confirmed.city)]
  await prisma.user.update({
    where: { id: user.id },
    data: { emailOptIn: true, preferredCities },
  })
  return NextResponse.json({ ok: true, account: true, enrolled: true, city: confirmed.city })
}
