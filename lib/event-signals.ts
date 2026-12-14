import { prisma } from '@/lib/db'
import { ageState } from '@/lib/profile-shared'

export type SignalKind = 'VIEW' | 'TICKET' | 'SHARE' | 'ITINERARY'

/**
 * Records a signed-in person's first interaction of this kind with an event. Returns true when it was new.
 *
 * Children's Code P1 (collection-time stop): signals are behavioural
 * profiling inputs — they feed organiser audience insights and the digest
 * taste/rank profile — so they are collected from ascertained adults only.
 * For a child-grade person (under 18, or age never ascertained) nothing is
 * written and the call reports "not new", the same not-counted treatment
 * the audience tracker gives non-adults. The check reads the stored birth
 * year fresh from the account row, never the session token, and fails
 * closed: a missing or unreadable row records nothing.
 */
export async function recordSignal(userId: string, eventId: string, kind: SignalKind): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { birthYear: true } })
    if (!user || ageState(user.birthYear) !== 'adult') return false
    const r = await prisma.eventSignal.createMany({ data: [{ userId, eventId, kind }], skipDuplicates: true })
    return r.count > 0
  } catch (err) {
    console.error('event signal failed', (err as Error)?.message)
    return false
  }
}
