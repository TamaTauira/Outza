import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { COPY } from './copy'

const BRANDS = /Ticketmaster|Moshtix|Oztix|Eventbrite/

test('the homepage hero subtext lives in one place and does not name ticket brands', () => {
  // B6 wedge: the subhead carries why this beats a search — one list, no
  // ticket spam, and the never-sell-tickets promise up in the hero.
  assert.equal(COPY.homeHero('Sydney'), 'Every gig, market and free thing in Sydney tonight — one list, no ticket spam. We never sell tickets.')
  assert.equal(COPY.homeHeroPending, 'Every gig, market and free thing tonight — one list, no ticket spam. We never sell tickets.')
  assert.doesNotMatch(COPY.homeHero('Sydney'), BRANDS)
  assert.doesNotMatch(COPY.homeHeroPending, BRANDS)
  assert.doesNotMatch(COPY.homeHero('Sydney'), /calling/i)
  const home = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
  assert.match(home, /COPY\.homeHero/)
  assert.doesNotMatch(home, BRANDS)
  assert.doesNotMatch(home, /Answer it/)
})

test('marketing blocks do not repeat the ticket-brand list', () => {
  const footer = readFileSync(new URL('./site-links.ts', import.meta.url), 'utf8')
  const promoters = readFileSync(new URL('../app/promoters/marketing.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(footer, BRANDS)
  assert.doesNotMatch(promoters, BRANDS)
})
