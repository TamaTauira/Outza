import { Check } from 'lucide-react'

const PLACEMENTS = [
  { name: 'Boost', where: 'Featured row in your event’s city, labelled Sponsored.' },
  { name: 'Spotlight', where: 'Same Featured row, above Boost.' },
  { name: 'Headliner', where: 'Top of that Featured row for the city.' },
] as const

const BENEFITS = [
  'See views, saves and ticket clicks on a free account',
  'See where people found the listing',
  'A weekly recap when you ask for one',
  'CSV export of your events',
  'Tracked links for the places you share',
  'Tips written from the numbers on the listing',
] as const

/**
 * A sample of the real weekly recap email (same subject, same table, same
 * summary line as lib/promoter-report). The event and figures are made up
 * and labelled as a sample — a promoter's own recap carries their real numbers.
 */
export function SampleWeeklyRecap() {
  return (
    <figure className="mt-[var(--vp-card-gap)] min-w-0 rounded-3xl border border-border bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-xl font-bold">The weekly recap, in your inbox</h3>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold">Sample</span>
      </div>
      <p className="mt-2 text-sm font-semibold">“Your VibePeep week, in one note”</p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[30rem] text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="py-2 pr-3 font-medium">Event</th>
              <th className="py-2 pr-3 text-right font-medium">Views</th>
              <th className="py-2 pr-3 text-right font-medium">Ticket clicks</th>
              <th className="py-2 pr-3 text-right font-medium">CTR</th>
              <th className="py-2 text-right font-medium">Saves / going</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-border">
              <td className="py-2 pr-3">Harbour Lights Live<br /><span className="text-xs text-muted-foreground">The Foundry · figures since it went live</span></td>
              <td className="py-2 pr-3 text-right tabular-nums">1,240</td>
              <td className="py-2 pr-3 text-right tabular-nums">96</td>
              <td className="py-2 pr-3 text-right tabular-nums">7.7%</td>
              <td className="py-2 text-right tabular-nums">58 / 12</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-sm"><span className="font-semibold">This week on VibePeep.</span> Opens 312. Get tickets 24. Saves 15. Reactions 6.</p>
      <figcaption className="mt-3 text-xs text-muted-foreground">Sample recap. The event, venue and figures are made up — yours arrives with your real numbers, every week you ask for it.</figcaption>
    </figure>
  )
}

/** Where each package sits. No sample numbers. */
export function DashboardPreview() {
  return (
    <div className="grid items-stretch gap-[var(--vp-card-gap)] lg:grid-cols-2">
      <div className="min-w-0 rounded-3xl border border-border bg-card p-5 shadow-sm">
        <h3 className="font-display text-xl font-bold">Where a package appears</h3>
        <ol className="mt-4 space-y-3">
          {PLACEMENTS.map((item, index) => (
            <li key={item.name} className="rounded-2xl border border-border px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Featured row · {index + 1}</p>
              <p className="mt-1 font-semibold">{item.name}</p>
              <p className="mt-1 text-sm text-muted-foreground">{item.where}</p>
            </li>
          ))}
        </ol>
        <p className="mt-4 text-sm text-muted-foreground">An evening pass and a day pass sit in Coming up next for that city, still labelled Sponsored. They do not replace the row above.</p>
      </div>
      <div className="min-w-0">
        <h3 className="font-display text-xl font-bold">What you can do</h3>
        <ul className="mt-4 space-y-2">
          {BENEFITS.map((line) => (
            <li key={line} className="flex items-start gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-[var(--vp-brand-orange-ink)]" aria-hidden />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
