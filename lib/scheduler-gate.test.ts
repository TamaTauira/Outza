import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { inProcessSchedulerEnabled } from './scheduler-gate'

test('the in-process scheduler is off unless a host opts in', () => {
  assert.equal(inProcessSchedulerEnabled({}), false)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: '' }), false)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: '0' }), false)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: 'false' }), false)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: 'yes' }), false)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: 'on' }), false)
})

test('an explicit opt-in starts the scheduler on a non-Vercel host', () => {
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: '1' }), true)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: 'true' }), true)
  assert.equal(inProcessSchedulerEnabled({ IN_PROCESS_SCHEDULER: ' TRUE ' }), true)
})

test('Vercel never runs the in-process scheduler, flag or no flag', () => {
  // Before this gate, register() returned early whenever VERCEL was set and
  // the cron routes in vercel.json did the work. That must stay true for
  // every env combination, so a stray flag in the Vercel project env can
  // never start a second scheduler next to Vercel Cron. The VERCEL leg is
  // truthiness, exactly as the old check read it: any non-empty value —
  // even '0', 'false' or a space — means Vercel.
  assert.equal(inProcessSchedulerEnabled({ VERCEL: '1' }), false)
  assert.equal(inProcessSchedulerEnabled({ VERCEL: '1', IN_PROCESS_SCHEDULER: '1' }), false)
  assert.equal(inProcessSchedulerEnabled({ VERCEL: '1', IN_PROCESS_SCHEDULER: 'true' }), false)
  assert.equal(inProcessSchedulerEnabled({ VERCEL: '0', IN_PROCESS_SCHEDULER: '1' }), false)
  assert.equal(inProcessSchedulerEnabled({ VERCEL: 'false', IN_PROCESS_SCHEDULER: '1' }), false)
  assert.equal(inProcessSchedulerEnabled({ VERCEL: ' ', IN_PROCESS_SCHEDULER: '1' }), false)
})

test('an empty VERCEL is unset — and there the opt-in is the deliberate change', () => {
  // The old code ran the scheduler on every non-Vercel host unconditionally.
  // With VERCEL empty the new code requires the flag instead: that default-off
  // flip is the prescribed fix (a Fly Machine must not wake the scheduler),
  // and it cannot occur on Vercel, which always injects a non-empty VERCEL.
  assert.equal(inProcessSchedulerEnabled({ VERCEL: '' }), false)
  assert.equal(inProcessSchedulerEnabled({ VERCEL: '', IN_PROCESS_SCHEDULER: '1' }), true)
})

test('instrumentation starts its timers only behind the gate', () => {
  const source = readFileSync(new URL('../instrumentation.ts', import.meta.url), 'utf8')
  assert.ok(source.includes("if (process.env.NEXT_RUNTIME !== 'nodejs') return"), 'the runtime early return must stay')
  const gate = source.indexOf('inProcessSchedulerEnabled(process.env)')
  assert.ok(gate > -1, 'register() must consult the scheduler gate')
  assert.ok(
    source.includes('if (!inProcessSchedulerEnabled(process.env)) return'),
    'register() must return when the gate is shut — the negation is the whole fix',
  )
  // Every timer in register() — setTimeout and setInterval alike — must sit
  // below the gate, or a job could start ungated.
  const timers = [...source.matchAll(/set(Timeout|Interval)\(/g)].map((m) => m.index)
  assert.ok(timers.length > 0, 'register() is expected to start timers below the gate')
  assert.ok(timers.every((i) => i > gate), 'the gate must be checked before any timer starts')
  assert.ok(!source.includes('if (process.env.VERCEL) return'), 'the VERCEL-only check is replaced by the gate')
})
