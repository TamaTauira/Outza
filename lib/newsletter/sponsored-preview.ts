import type { NlEvent } from './rank'
import { sponsoredBlock, type RenderInput, type Slot } from './render'

/**
 * The Newsletter boost slot as the digest email itself renders it, for
 * the promoter surfaces that sell the add-on (/pricing). The builder
 * preview is a client component and cannot host this server-side
 * renderer (its chain reads the email signing secret and Node mail
 * modules), so it shows a simplified panel built from the same shared
 * wording in lib/newsletter/sponsored.ts, labelled as such.
 *
 * The block is produced by the email's own sponsoredBlock renderer —
 * same section heading, same Sponsored labelling, same card — populated
 * with a clearly-labelled sample event. The sample carries no price and
 * its id is empty, so its card link resolves to the home page, never to
 * a fabricated event page (the lib/email-preview sample rule).
 */
const sampleEvent = {
  id: '',
  title: 'Your event title (sample)',
  description: 'A sample event, standing in for yours.',
  date: new Date('2027-01-15T00:00:00.000Z'),
  endDate: null,
  time: '19:30',
  endTime: null,
  venueName: 'Your venue',
  venueAddress: '',
  suburb: 'Your suburb',
  city: 'Sydney',
  category: 'Music',
  subTags: [],
  isFree: false,
  isLGBTI: false,
  price: null,
  priceMin: null,
  priceMax: null,
  feesIncluded: false,
  imageUrl: null,
  ticketUrl: null,
  source: 'promoter',
  sources: ['promoter'],
  status: 'SCHEDULED',
  statusSource: null,
  lastVerifiedAt: null,
  updatedAt: new Date('2027-01-01T00:00:00.000Z'),
  createdAt: new Date('2027-01-01T00:00:00.000Z'),
  latitude: null,
  longitude: null,
  ageRestriction: null,
  recurrence: null,
  duplicateOfId: null,
  promoterId: null,
  views: 0,
  ticketClicks: 0,
  imageAsset: null,
  _count: { savedBy: 0, attendees: 0 },
  score: 0,
  why: ['paid:newsletter-boost'],
  whyLine: 'Paid placement from the organiser',
  travel: null,
  hasImage: false,
  popularity: 0,
} as unknown as NlEvent

export function sampleSponsoredBlockHtml(): string {
  const slot: Slot = { ev: sampleEvent, img: null, blurb: 'The short line written about your event for the digest.' }
  const input: RenderInput = {
    ctx: { sendId: 'sample', edition: 'weekly', issueDate: '2027-01-14', city: 'Sydney' },
    userId: 'sample',
    email: '',
    editionKey: 'weekly',
    city: 'Sydney',
    from: new Date('2027-01-14T00:00:00.000Z'),
    to: new Date('2027-01-21T00:00:00.000Z'),
    greeting: '',
    intro: '',
    preview: '',
    subject: '',
    cta: 'A',
    nearTitle: '',
    becauseTitle: null,
    reminderOptIn: false,
    hero: null,
    weekend: [],
    because: [],
    saved: [],
    free: [],
    popular: [],
    sponsored: [slot],
    sponsoredPos: 'mid',
    trackOpens: false,
    trackClicks: false,
  }
  return sponsoredBlock(input)
}
