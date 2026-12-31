import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// S4 guest acknowledgement wiring pins. The routes themselves need a
// database to exercise, so these pin the shape that matters: a guest
// who supplied an email is thanked via the existing S4 copy
// (sendReportThanks -> sendTemplate, which honours suppression), a
// signed-in reporter still goes to their account address first, and
// the duplicate return sits before any send so duplicates never ack.
const ROUTES = ['../app/api/events/[id]/report/route.ts', '../app/api/local/[id]/report/route.ts']

for (const route of ROUTES) {
  test(`S4 thanks reach guest reporters in ${route}`, () => {
    const source = readFileSync(new URL(route, import.meta.url), 'utf8')
    assert.ok(
      source.includes('const reporterEmail = me?.email ?? (email || null)'),
      'signed-in account address first, guest-supplied email as the fallback',
    )
    assert.ok(source.includes('sendReportThanks(reporterEmail)'), 'thanks go through the existing S4 sender')
    const duplicateAt = source.indexOf('duplicate: true')
    const sendAt = source.indexOf('sendReportThanks(reporterEmail)')
    assert.ok(duplicateAt !== -1 && sendAt !== -1 && duplicateAt < sendAt, 'duplicates return before any thanks send')
  })
}

for (const route of ROUTES) {
  test(`guest ack in ${route} claims the ack caps; signed-in path is uncapped`, () => {
    const source = readFileSync(new URL(route, import.meta.url), 'utf8')
    assert.ok(source.includes('claimGuestReportAck({ email: reporterEmail, ip: reportIp })'), 'guest ack must claim the caps')
    assert.ok(source.includes('const ackAllowed = me?.email'), 'signed-in reporters bypass the guest ack caps')
    const claimAt = source.indexOf('claimGuestReportAck(')
    const sendAt = source.indexOf('sendReportThanks(reporterEmail)')
    assert.ok(claimAt !== -1 && sendAt !== -1 && claimAt < sendAt, 'caps are claimed before any send')
    assert.ok(source.includes('normaliseEmailIdentity(email)'), 'guest dedupe keys on normalised inbox identity')
  })
}
