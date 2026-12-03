import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// FB1 (Ruthless Audit v2 Highs — N4 + N8) pins.
// N4: /join never had a route and returned the site 404; it is now a
// permanent (308) alias to /signup in next.config.js redirects(),
// following the existing dead-route alias pattern (/signin, /explore…).
// N8: "Back to events" chrome leaked onto /account — the account client
// rendered BackToEventsLink for every non-promoter. That link belongs to
// event surfaces only; the event detail page keeps it.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('/join permanently redirects to /signup', () => {
  const config = read('../next.config.js')
  assert.ok(
    config.includes("{ source: '/join', destination: '/signup', statusCode: 308 }"),
    'next.config.js redirects() must carry the /join → /signup 308 entry',
  )
})

test('existing redirect aliases are untouched', () => {
  const config = read('../next.config.js')
  for (const entry of [
    "{ source: '/signin', destination: '/login', statusCode: 308 }",
    "{ source: '/explore', destination: '/', statusCode: 308 }",
    "{ source: '/promote', destination: '/promoters', statusCode: 308 }",
    "{ source: '/watchlist', destination: '/account', statusCode: 308 }",
  ]) {
    assert.ok(config.includes(entry), `existing redirect missing: ${entry}`)
  }
})

test('/account renders no Back to events link', () => {
  const account = read('../app/account/account-client.tsx')
  assert.ok(!account.includes('BackToEventsLink'), 'account client must not use BackToEventsLink')
  assert.ok(!account.includes('Back to events'), 'account surface must not render the Back to events label')
  assert.ok(
    account.includes('Promoter dashboard'),
    'the promoter branch keeps its Promoter dashboard link — only the consumer Back to events branch goes',
  )
})

test('event surfaces keep the Back to events link', () => {
  const eventPage = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(eventPage.includes('BackToEventsLink'), 'the event detail page keeps BackToEventsLink')
  const component = read('../components/back-to-events-link.tsx')
  assert.ok(component.includes('export function BackToEventsLink'), 'the shared component itself is unchanged')
})
