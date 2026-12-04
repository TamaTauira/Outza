import type { ListingProvenance } from '@/lib/listing-provenance'
import { freshCheckedLabel } from '@/lib/listing-window'
import { isGenericCouncilLanding, rewriteCouncilListingUrl } from '@/lib/listing-link'

function sourceHrefFor(provenance: ListingProvenance): string | null {
  const href = rewriteCouncilListingUrl(provenance.sourceUrl)
  return href && !isGenericCouncilLanding(href) ? href : null
}

function detailLines(provenance: ListingProvenance | null): string[] {
  const checked = provenance ? freshCheckedLabel(provenance.lastChecked) : null
  return [
    provenance
      ? `From ${provenance.sourceLabel}${checked ? ` · Last checked ${checked}` : ''}. That's our last look, not a live ticket check.`
      : null,
    provenance?.checkNote ?? null,
    'Event details may change. Confirm times, availability and prices with the organiser before attending.',
    provenance && provenance.otherSources.length > 0
      ? `Also spotted on ${provenance.otherSources.join(', ')}. Those copies sit on this one listing.`
      : null,
    provenance?.filledNote ?? null,
    provenance?.organiserNote ?? null,
    provenance?.venueNote ?? null,
    provenance?.statusNote ?? null,
  ].filter((line): line is string => !!line)
}

/**
 * The one quiet provenance line for the event page (B5/R-10): where the
 * listing came from and when we last checked it. VibePeep never sells
 * tickets, and the line says so once — the full provenance bookkeeping
 * lives in the "How listings work" disclosure at the foot of the page
 * instead of stacked under the title.
 */
export function ListingSources({ provenance }: { provenance: ListingProvenance }) {
  const checked = freshCheckedLabel(provenance.lastChecked)
  const sourceLink = sourceHrefFor(provenance)
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      Listing info from {sourceLink
        ? <a href={sourceLink} target="_blank" rel="noopener noreferrer" className="vp-hit-link underline underline-offset-2 hover:text-foreground">{provenance.sourceLabel}</a>
        : provenance.sourceLabel}
      {checked ? `, checked ${checked}` : ''}
      {' '}— we don&apos;t sell tickets.
    </p>
  )
}

/**
 * The provenance detail, behind one disclosure at the foot of the event
 * page. Rendered for every event — the details-may-change line is owed
 * even on the rare listing with no provenance record.
 */
export function ListingHowItWorks({ provenance }: { provenance: ListingProvenance | null }) {
  const lines = detailLines(provenance)
  return (
    <details className="text-xs leading-relaxed text-muted-foreground">
      <summary className="cursor-pointer font-medium text-foreground/80 underline-offset-2 hover:underline">How listings work</summary>
      <div className="mt-2 space-y-1">
        {lines.map((line) => <p key={line}>{line}</p>)}
      </div>
    </details>
  )
}
