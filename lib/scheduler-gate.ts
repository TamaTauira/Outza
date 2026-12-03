/**
 * Gate for the in-process scheduler in instrumentation.ts (source refresh,
 * digests, watch mail, owner and intel jobs on setInterval timers).
 *
 * The scheduler exists for hosts with no external scheduler. It is opt-in
 * because an external scheduler owns these jobs in production — Vercel Cron
 * today, the Fly scheduler after the hosting migration — and running them
 * in-process as well would duplicate them: every process would refresh and,
 * worse, send digests. So the gate stays shut unless a host deliberately
 * opts in with IN_PROCESS_SCHEDULER=1 (or "true"), and it stays shut on
 * Vercel no matter what the flag says — Vercel Cron is the scheduler there,
 * exactly as before this gate existed.
 *
 * Keep this module import-free and side-effect-free: instrumentation.ts is
 * loaded for every runtime, the edge bundle included.
 */
export function inProcessSchedulerEnabled(env: NodeJS.ProcessEnv): boolean {
  if (env.VERCEL) return false
  const flag = (env.IN_PROCESS_SCHEDULER ?? '').trim().toLowerCase()
  return flag === '1' || flag === 'true'
}
