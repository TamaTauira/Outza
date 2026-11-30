import { prisma } from '@/lib/db'
import { decide, loadRuleConfig, saveRuleConfig } from '@/lib/ops/decide'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { BOOKKEEPING_ACTIONS, tallyByRule, tripwireTrips } from '@/lib/ops/sample'
import type { RuleKey } from '@/lib/ops/types'

export const TRIPWIRE_WINDOW_DAYS = 28

/**
 * Undo tripwire. If the owner has undone more than 10% of a rule's
 * sampled bot decisions over the last four weeks, the rule switches
 * itself off and its class routes to the owner until a person reviews
 * it and switches it back on. Runs before the resolver reads the rule
 * config, so a rule that trips is off for the run that trips it.
 *
 * A tripwire failure is logged and the run continues with the existing
 * config: the tripwire is a safeguard layered on top of the 30-day
 * undo, not a gate the whole resolver depends on.
 */
export async function runTripwire(now = new Date()): Promise<{ disabled: RuleKey[] }> {
  await ensureOpsTables()
  const since = new Date(now.getTime() - TRIPWIRE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  const rows = await prisma.opsDecision.findMany({
    where: {
      createdAt: { gte: since },
      actor: { in: ['bot:rules', 'bot:ai'] },
      action: { notIn: [...BOOKKEEPING_ACTIONS] },
    },
    select: { id: true, kind: true, undoneAt: true },
  })
  const tallies = tallyByRule(rows)
  const { enabled } = await loadRuleConfig()
  const disabled: RuleKey[] = []
  for (const [rule, tally] of tallies) {
    if (!enabled[rule] || !tripwireTrips(tally)) continue
    await saveRuleConfig({ key: rule, enabled: false })
    await decide({
      kind: 'OPS_TRIPWIRE',
      targetType: 'ops_setting',
      targetId: rule,
      action: 'rule-disabled',
      reason: `The owner undid ${tally.undone} of ${tally.sampled} sampled decisions for this rule in ${TRIPWIRE_WINDOW_DAYS} days, over the 10% tripwire. The rule is off; the class routes to the owner until it is reviewed and switched back on.`,
      confidence: 1,
      actor: 'bot:rules',
    })
    console.warn(`[ops] tripwire disabled rule ${rule}: ${tally.undone}/${tally.sampled} sampled decisions undone`)
    disabled.push(rule)
  }
  return { disabled }
}
