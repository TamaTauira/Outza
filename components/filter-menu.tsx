'use client'

import { forwardRef, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { CATEGORIES, areaGroupsFor, areasForCity, knownCategories, selectedSubTags, sortAreasAZ, withCategories, type CategoryDef } from '@/lib/categories'
import type { TimeWindow } from '@/lib/board'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { datePresetRange, type FilterState } from '@/components/filter-panel'

/**
 * The embedded filter menu for the board's Browse everything section: the
 * drawer's groups (When, the two toggles, Category, Area) rebuilt as in-page
 * controls — a dropdown chip row with popovers on desktop, a slim Filters
 * bar that expands into the full panel on a phone. One component set feeds
 * every surface, so the popovers and the panel can never drift apart.
 */

/** Uppercase group heading (When / Category / Area), the drawer's label style. */
export function MenuGroupLabel({ children }: { children: ReactNode }) {
  return <p className="mb-2 text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">{children}</p>
}

interface MenuChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean
  sm?: boolean
  children?: ReactNode
  /** card: a muted pill on the card ground. panel: bare text on the muted panel ground, so only the selected chip reads as a pill. */
  tone?: 'card' | 'panel'
}

/** One pill chip in the menu's language: quiet until it holds a value, then the solid foreground pill. */
export const MenuChip = forwardRef<HTMLButtonElement, MenuChipProps>(function MenuChip(
  { active, sm, tone = 'card', className, type, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-pressed={active}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full transition-colors',
        sm ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-sm',
        active
          ? 'bg-foreground font-semibold text-background'
          : tone === 'panel'
            ? 'font-medium text-foreground hover:bg-foreground/5'
            : 'bg-muted font-medium text-foreground hover:bg-muted/80',
        className,
      )}
      {...props}
    />
  )
})

const TIME_CHOICES: { key: TimeWindow; label: string }[] = [
  { key: 'now', label: 'Now & next' },
  { key: 'hour', label: 'Next 60 min' },
  { key: 'all', label: 'Full day' },
]

const DATE_PRESETS: { key: string; label: string }[] = [
  { key: 'weekend', label: 'This Weekend' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
]

/**
 * The When group: the time-of-day choices (the same value the board
 * highlights, via `when`/`onWhen`), the date presets, and the from–to
 * range. Evening is not a choice here — the When bar's Night covers it.
 */
export function WhenMenu({
  filters,
  onChange,
  when,
  onWhen,
  tone = 'card',
  separated = false,
  onPick,
  city,
}: {
  filters: FilterState
  onChange: (filters: FilterState) => void
  when: '' | TimeWindow
  onWhen: (when: TimeWindow) => void
  tone?: 'card' | 'panel'
  /** Popover form: a rule and a "Date range" label sit above the range inputs. */
  separated?: boolean
  /** Called after a preset pick, so a popover can close. */
  onPick?: () => void
  /** The board's city, so the weekend preset is the bar's own weekend range. */
  city?: string
}) {
  const pickPreset = (key: string) => {
    if (filters.datePreset === key) onChange({ ...filters, datePreset: '', dateFrom: '', dateTo: '' })
    else {
      // A weekend pick is the When bar's Weekend segment by another door:
      // same city weekend range (datePresetRange with the city), and the
      // same full-day window the segment sets — applied first, because
      // onWhen clears the date fields and the preset's range lands after.
      if (key === 'weekend') onWhen('all')
      onChange({ ...filters, datePreset: key, ...datePresetRange(key, city) })
    }
    onPick?.()
  }
  return (
    <div>
      <MenuGroupLabel>When</MenuGroupLabel>
      <div className="flex flex-wrap gap-1.5">
        {TIME_CHOICES.map((p) => (
          <MenuChip
            key={p.key}
            tone={tone}
            active={when === p.key}
            onClick={() => {
              onWhen(p.key)
              onPick?.()
            }}
          >
            {p.label}
          </MenuChip>
        ))}
        {DATE_PRESETS.map((p) => (
          <MenuChip key={p.key} tone={tone} active={filters.datePreset === p.key} onClick={() => pickPreset(p.key)}>
            {p.label}
          </MenuChip>
        ))}
      </div>
      {separated ? (
        <>
          <div className="mt-3.5 border-t border-border" />
          <p className="mt-3 text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">Date range</p>
        </>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        {(
          [
            ['dateFrom', 'From'],
            ['dateTo', 'To'],
          ] as const
        ).map(([field, label]) => (
          <label key={field} className="block min-w-0">
            <span className="mb-1 block text-xs font-semibold text-muted-foreground">{label}</span>
            <input
              type="date"
              value={filters[field]}
              onChange={(e) => onChange({ ...filters, [field]: e.target.value, datePreset: '' })}
              className="vp-date-input block h-9 w-full min-w-0 max-w-full rounded-[10px] border border-input bg-background px-2 text-xs text-foreground sm:px-2.5"
            />
          </label>
        ))}
      </div>
    </div>
  )
}

/** A labelled switch row, the drawer's toggle idiom: label, then the shared switch in its canonical form. */
export function ToggleRow({
  label,
  checked,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  onCheckedChange: (value: boolean) => void
}) {
  return (
    <div className="flex min-w-[200px] flex-1 items-center gap-2.5">
      <span className="flex-1 text-sm font-medium">{label}</span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} aria-label={label} />
    </div>
  )
}

/**
 * The Category group: chips for the ten categories, and under them a
 * styles well for every picked category at once. Styles are a
 * multi-select — several in one category, and across categories,
 * together — and a category's well stays open while its category stays
 * picked, so a pick in one well never folds another away. Unpicking a
 * category drops its styles with it (see withCategories).
 */
export function CategoryMenu({
  filters,
  onChange,
}: {
  filters: FilterState
  onChange: (filters: FilterState) => void
}) {
  const picked = knownCategories(filters.categories?.length ? filters.categories : filters.category ? [filters.category] : [])
  const selected = selectedSubTags(filters)
  const toggleTag = (tag: string) =>
    onChange({ ...filters, subTags: selected.includes(tag) ? selected.filter((t) => t !== tag) : [...selected, tag] })
  const wells = picked
    .map((name) => CATEGORIES.find((c) => c.name === name))
    .filter((c): c is CategoryDef => !!c && c.subTags.length > 0)
  return (
    <div>
      <MenuGroupLabel>Category</MenuGroupLabel>
      <div className="flex flex-wrap gap-1.5">
        {CATEGORIES.map((cat) => {
          const active = picked.includes(cat.name)
          return (
            <MenuChip
              key={cat.name}
              tone="panel"
              active={active}
              onClick={() => onChange(withCategories(filters, active ? picked.filter((n) => n !== cat.name) : [...picked, cat.name]))}
            >
              {cat.name}
              {active && cat.subTags.length > 0 ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : null}
            </MenuChip>
          )
        })}
      </div>
      {wells.map((cat) => (
        <div key={cat.name} className="mt-2 rounded-xl bg-card p-3">
          <MenuGroupLabel>{cat.name} styles</MenuGroupLabel>
          <div className="flex flex-wrap gap-1.5">
            {cat.subTags.map((tag) => (
              <MenuChip key={tag} sm tone="panel" active={selected.includes(tag)} onClick={() => toggleTag(tag)}>
                {tag}
              </MenuChip>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * The Area group: All Areas, then one collapsible section per header
 * city — the board's area groups where it has them (Sydney, Wollongong &
 * the Illawarra, Newcastle & the Hunter on the NSW Coast board), or the
 * one city itself on a single-city board. A header only opens and closes
 * its section; a group's whole-area pick rides as the first chip inside,
 * so narrowing to a whole area stays one tap once the section is open.
 * Sections rest closed, except the one holding the current pick — which
 * is open whenever the pick lands, even if the value arrived while the
 * menu was already mounted — and a closed header still names a suburb
 * pick inside it (a whole-area pick keeps its check). A pick that names
 * somewhere outside this board's catalogue (a stale link, another city's
 * suburb) rides as a chip beside All Areas instead, so an active area
 * filter is never hidden. `query` filters the chips (the Suburb popover's
 * search); while a search runs, every section with a match renders open
 * so results are never folded away.
 */
export function AreaMenu({
  city,
  value,
  onPick,
  tone = 'card',
  sm = false,
  query = '',
}: {
  city: string
  value: string
  onPick: (value: string) => void
  tone?: 'card' | 'panel'
  sm?: boolean
  query?: string
}) {
  const groups = areaGroupsFor(city)
  const all = areasForCity(city)
  const claimed = new Set<string>()
  for (const g of groups) for (const s of g.suburbs) claimed.add(s)
  const home = all.filter((s) => !claimed.has(s) && !groups.some((g) => g.label === s))
  // Suburbs present A–Z inside every section (sortAreasAZ); the section
  // structure itself — the board's area groups, in their own order — is
  // unchanged, and membership reads the same sets either way.
  const sections: { label: string; pickable: boolean; suburbs: string[] }[] = groups.length
    ? groups.map((g) => ({
        label: g.label,
        pickable: true,
        suburbs: sortAreasAZ(g.suburbs.length ? g.suburbs : g.storedCities.includes(city) ? home : []),
      }))
    : [{ label: city, pickable: false, suburbs: sortAreasAZ(all) }]
  const q = query.trim().toLowerCase()
  const matches = (s: string) => !q || s.toLowerCase().includes(q)
  const baseId = useId().replace(/[^a-zA-Z0-9]/g, '')
  // Explicit toggles only; a section with no toggle recorded falls back to
  // open when it holds the current pick, so the pick's section is open on
  // mount and whenever the value arrives while the menu is already mounted
  // (picked in the other surface, restored from the URL) — the header
  // indicator below covers the case where the user folds it shut again.
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const valuePlaced = !value || sections.some((s) => value === s.label || s.suburbs.includes(value))
  let anyVisible = false
  const rendered = sections.map((section, index) => {
    const visible = section.suburbs.filter(matches)
    const headingHit = section.pickable ? matches(section.label) : false
    if (q && !visible.length && !headingHit) return null
    anyVisible = true
    const containsPick = !!value && (value === section.label || section.suburbs.includes(value))
    const isOpen = q ? true : (open[section.label] ?? containsPick)
    const wholePicked = section.pickable && value === section.label
    const pickedSuburb = !wholePicked && section.suburbs.includes(value) ? value : ''
    const panelId = `${baseId}-area-${index}`
    return (
      <div key={section.label}>
        <button
          type="button"
          onClick={() => {
            // While a search runs every matching section renders open; a
            // toggle then would be invisible now and a surprise when the
            // query clears, so the header is inert until the search ends.
            if (!q) setOpen((o) => ({ ...o, [section.label]: !(o[section.label] ?? containsPick) }))
          }}
          aria-expanded={isOpen}
          aria-controls={isOpen ? panelId : undefined}
          className="mt-2 flex min-h-11 w-full items-center gap-1.5 py-1.5 text-left text-sm font-semibold text-foreground"
        >
          <span className="min-w-0 flex-1 truncate">{section.label}</span>
          {wholePicked ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
          {!isOpen && pickedSuburb ? <span className="shrink-0 text-xs font-semibold text-primary">{pickedSuburb}</span> : null}
          {isOpen ? <ChevronUp className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden />}
        </button>
        {isOpen ? (
          <div id={panelId} className="flex flex-wrap gap-1.5 pb-1 pt-0.5">
            {section.pickable ? (
              <MenuChip sm={sm} tone={tone} active={wholePicked} onClick={() => onPick(wholePicked ? '' : section.label)}>
                {section.label}
              </MenuChip>
            ) : null}
            {visible.map((s) => (
              <MenuChip key={s} sm={sm} tone={tone} active={value === s} onClick={() => onPick(value === s ? '' : s)}>
                {s}
              </MenuChip>
            ))}
          </div>
        ) : null}
      </div>
    )
  })
  return (
    <div>
      <MenuGroupLabel>Area</MenuGroupLabel>
      <div className="flex flex-wrap gap-1.5">
        <MenuChip tone={tone} active={!value} onClick={() => onPick('')}>
          All Areas
        </MenuChip>
        {!valuePlaced ? (
          <MenuChip tone={tone} active onClick={() => onPick('')}>
            {value}
          </MenuChip>
        ) : null}
      </div>
      {rendered}
      {q && !anyVisible ? <p className="mt-2 text-sm text-muted-foreground">No suburbs or areas match your search.</p> : null}
    </div>
  )
}

const LOCAL_DATE_PRESETS: { key: 'weekend' | 'week' | 'month'; label: string; when: string }[] = [
  { key: 'weekend', label: 'This Weekend', when: 'weekend' },
  { key: 'week', label: 'This Week', when: '7' },
  { key: 'month', label: 'This Month', when: '30' },
]

/**
 * The Local board's filter panel: the same panel shell, group labels,
 * chips and switch rows as the board's FilterMenuPanel, configured for
 * Local's own facets — its types in place of the board's categories
 * (the same multi-select union), its listings' suburbs in place of the
 * board's area catalogue, and its When presets (weekend / 7 days /
 * 30 days) with the same From–To date range. The time-of-day choices
 * are not repeated here: Local's When bar above the panel already
 * carries Day and Night. Local types carry no per-item styles, so
 * there is no styles well.
 */
export function LocalFilterMenuPanel({
  types,
  pickedTypes,
  onToggleType,
  suburb,
  suburbs,
  onSuburb,
  isFree,
  isLGBTI,
  onToggle,
  when,
  onPreset,
  dateFrom,
  dateTo,
  onRange,
}: {
  types: { key: string; label: string }[]
  pickedTypes: string[]
  onToggleType: (key: string) => void
  suburb: string
  suburbs: string[]
  onSuburb: (value: string) => void
  isFree: boolean
  isLGBTI: boolean
  onToggle: (key: 'isFree' | 'isLGBTI', value: boolean) => void
  /** Local's When value: 'weekend' | '7' | '30' | a bar pick ('today' | 'tonight' | an ISO date). */
  when: string
  onPreset: (key: 'weekend' | 'week' | 'month') => void
  dateFrom: string
  dateTo: string
  onRange: (from: string, to: string) => void
}) {
  const rangeActive = !!(dateFrom && dateTo)
  // The Area chips present A–Z (sortAreasAZ), whatever order the feed
  // supplied them in; the picked suburb's membership reads the same set.
  const orderedSuburbs = sortAreasAZ(suburbs)
  return (
    <div className="rounded-2xl bg-muted px-3.5 py-3 pb-4 sm:px-[18px] sm:pb-[18px] sm:pt-3.5">
      <div>
        <MenuGroupLabel>When</MenuGroupLabel>
        <div className="flex flex-wrap gap-1.5">
          {LOCAL_DATE_PRESETS.map((p) => (
            <MenuChip key={p.key} tone="panel" active={!rangeActive && when === p.when} onClick={() => onPreset(p.key)}>
              {p.label}
            </MenuChip>
          ))}
        </div>
        <div className="mt-3.5 border-t border-border" />
        <p className="mt-3 text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">Date range</p>
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          {(
            [
              ['dateFrom', 'From'],
              ['dateTo', 'To'],
            ] as const
          ).map(([field, label]) => (
            <label key={field} className="block min-w-0">
              <span className="mb-1 block text-xs font-semibold text-muted-foreground">{label}</span>
              <input
                type="date"
                value={field === 'dateFrom' ? dateFrom : dateTo}
                onChange={(e) => onRange(field === 'dateFrom' ? e.target.value : dateFrom, field === 'dateTo' ? e.target.value : dateTo)}
                className="vp-date-input block h-9 w-full min-w-0 max-w-full rounded-[10px] border border-input bg-background px-2 text-xs text-foreground sm:px-2.5"
              />
            </label>
          ))}
        </div>
      </div>
      <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
        <ToggleRow label="Free only" checked={isFree} onCheckedChange={(v) => onToggle('isFree', v)} />
        <ToggleRow label="LGBTIQ+ events" checked={isLGBTI} onCheckedChange={(v) => onToggle('isLGBTI', v)} />
      </div>
      <div className="mt-5">
        <MenuGroupLabel>Type</MenuGroupLabel>
        <div className="flex flex-wrap gap-1.5">
          {types.map((t) => (
            <MenuChip key={t.key} tone="panel" active={pickedTypes.includes(t.key)} onClick={() => onToggleType(t.key)}>
              {t.label}
            </MenuChip>
          ))}
        </div>
      </div>
      {suburbs.length > 0 || suburb ? (
        <div className="mt-5">
          <MenuGroupLabel>Area</MenuGroupLabel>
          <div className="flex flex-wrap gap-1.5">
            <MenuChip tone="panel" active={!suburb} onClick={() => onSuburb('')}>
              All Areas
            </MenuChip>
            {suburb && !suburbs.includes(suburb) ? (
              <MenuChip tone="panel" active onClick={() => onSuburb('')}>
                {suburb}
              </MenuChip>
            ) : null}
            {orderedSuburbs.map((s) => (
              <MenuChip key={s} tone="panel" active={suburb === s} onClick={() => onSuburb(suburb === s ? '' : s)}>
                {s}
              </MenuChip>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The full filter menu as one panel in the section's muted-panel style:
 * When, the toggles, Category and Area, with no header row — the rail's
 * Filters segment above the panel carries the active count and the
 * reset, and it is also what closes the panel. One panel serves every
 * surface, phone and desktop alike.
 */
export function FilterMenuPanel({
  filters,
  onChange,
  when,
  onWhen,
  city,
}: {
  filters: FilterState
  onChange: (filters: FilterState) => void
  when: '' | TimeWindow
  onWhen: (when: TimeWindow) => void
  city: string
}) {
  const update = (partial: Partial<FilterState>) => onChange({ ...filters, ...partial })
  return (
    <div className="rounded-2xl bg-muted px-3.5 py-3 pb-4 sm:px-[18px] sm:pb-[18px] sm:pt-3.5">
      <WhenMenu filters={filters} onChange={onChange} when={when} onWhen={onWhen} tone="panel" city={city} />
      <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
        <ToggleRow label="Free only" checked={filters.isFree} onCheckedChange={(v) => update({ isFree: v })} />
        <ToggleRow label="LGBTIQ+ events" checked={filters.isLGBTI} onCheckedChange={(v) => update({ isLGBTI: v })} />
      </div>
      <div className="mt-5">
        <CategoryMenu filters={filters} onChange={onChange} />
      </div>
      <div className="mt-5">
        <AreaMenu city={city} value={filters.suburb} onPick={(v) => update({ suburb: v })} tone="panel" />
      </div>
    </div>
  )
}
