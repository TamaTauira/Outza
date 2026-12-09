'use client'

import { forwardRef, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Calendar, Check, ChevronDown, ChevronUp } from 'lucide-react'
import { CATEGORIES, areaGroupsFor, areasForCity, knownCategories, selectedSubTags, sortAreasAZ, type CategoryDef } from '@/lib/categories'
import { auToIso, isoToAu, typedAuDate } from '@/lib/au-date'
import type { TimeWindow } from '@/lib/board'
import { Switch } from '@/components/ui/switch'
import { BottomSheet } from '@/components/ui/bottom-sheet'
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
  /** card: a muted pill on the card ground. panel: a bordered chip on the background ground. Both tones share the flat-orange selected treatment. */
  tone?: 'card' | 'panel'
}

/** One pill chip in the menu's language: quiet until it holds a value, then the shared flat-orange selected treatment. */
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
        tone === 'panel' ? (sm ? 'h-10 px-2.5 text-xs' : 'h-10 px-3 text-sm') : sm ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-sm',
        active
          ? 'bg-primary font-semibold text-on-primary'
          : tone === 'panel'
            ? 'border border-input bg-background font-medium text-foreground hover:bg-muted'
            : 'bg-muted font-medium text-foreground hover:bg-muted/80',
        className,
      )}
      {...props}
    />
  )
})

/** The MenuChip panel tone as a class string, for a control that is
 * not a MenuChip itself (the When section's Pick-a-date popover
 * trigger, which Radix renders as its own button) — same 40px height,
 * same flat-orange selected treatment (the primary token),
 * so the trigger reads as one of the panel's chips. */
export function panelChipClass(active: boolean) {
  return cn(
    'inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-sm transition-colors',
    active ? 'bg-primary font-semibold text-on-primary' : 'border border-input bg-background font-medium text-foreground hover:bg-muted',
  )
}

/** One choice in a When section's lead row — the bar model (Day /
 * Night / Weekend) carried into the panel (audit v3 H2). */
export interface WhenLeadChoice {
  key: string
  label: string
  active: boolean
  onClick: () => void
}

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
 * Whether the date pair is in error: any field whose text is non-empty
 * and does not parse to exactly its committed ISO value, or a committed
 * range that is itself inverted (from after to).
 */
function pairError(textFrom: string, textTo: string, committedFrom: string, committedTo: string): boolean {
  const fieldError = (text: string, committed: string) => {
    if (text === '') return false
    const iso = auToIso(text)
    return iso === null || iso !== committed
  }
  if (fieldError(textFrom, committedFrom) || fieldError(textTo, committedTo)) return true
  return !!(committedFrom && committedTo && committedFrom > committedTo)
}

/**
 * The From–To date range as typed dd/mm/yyyy text fields (H4): the
 * native date inputs rendered as a keyboard on phones, so the range is
 * typed instead — masked as digits are entered, committed as ISO as
 * soon as a complete real date stands, and guarded as a pair: a commit
 * that would invert the range is refused, and on blur any text that is
 * not the committed date raises the one helper line under the pair.
 */
export function DateRangeFields({
  dateFrom,
  dateTo,
  onCommit,
  externalDeps,
}: {
  dateFrom: string
  dateTo: string
  onCommit: (field: 'dateFrom' | 'dateTo', iso: string) => void
  /**
   * Signal owned by the caller: it must change on every committed
   * filter action outside these fields (a preset, Reset, a bar pick, a
   * toggle, a suburb/type pick) — including an action that writes
   * values equal to those already held, which the date strings alone
   * cannot signal ('' over '' is indistinguishable from nothing
   * happening). Discover passes its filters object, whose identity
   * changes on every committed action; Local's panel passes its own
   * action tick alongside its filter values, because its setters bail
   * on a same-value write.
   */
  externalDeps: unknown[]
}) {
  const [textFrom, setTextFrom] = useState(() => isoToAu(dateFrom))
  const [textTo, setTextTo] = useState(() => isoToAu(dateTo))
  // Focus lives in a ref, not state: blurring must never by itself
  // re-run the re-sync effects below and wipe uncommitted text — an
  // invalid or partial entry stays in its field under the error border
  // so it can be inspected and corrected.
  const focusedRef = useRef<'dateFrom' | 'dateTo' | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (focusedRef.current !== 'dateFrom') setTextFrom(isoToAu(dateFrom))
  }, [dateFrom])
  useEffect(() => {
    if (focusedRef.current !== 'dateTo') setTextTo(isoToAu(dateTo))
  }, [dateTo])
  // Recompute the error whenever a committed date string changes: a
  // field whose committed value just changed and that is not focused
  // is about to be re-synced by the effects above, so its post-sync
  // text is isoToAu(committed); every other field keeps its current
  // text. Uncommitted text therefore survives blur and this recompute,
  // and is re-synced only when its own committed value changes or when
  // the external-action effect below lands.
  const prevCommittedRef = useRef({ from: dateFrom, to: dateTo })
  useEffect(() => {
    const prev = prevCommittedRef.current
    prevCommittedRef.current = { from: dateFrom, to: dateTo }
    const nextFrom = focusedRef.current !== 'dateFrom' && dateFrom !== prev.from ? isoToAu(dateFrom) : textFrom
    const nextTo = focusedRef.current !== 'dateTo' && dateTo !== prev.to ? isoToAu(dateTo) : textTo
    setError(pairError(nextFrom, nextTo, dateFrom, dateTo))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo])
  // External-action signal: the effects above are keyed on the date
  // strings, so an external committed action that writes the same
  // strings (Reset or a bar clear over already-empty dates, a preset
  // whose from equals the committed from) would otherwise leave
  // uncommitted text and its error standing. This effect runs whenever
  // the caller's externalDeps change. A commit made by these fields
  // themselves also changes those deps (the parent rebuilds its filter
  // state), so attemptCommit and the clear path record the intended
  // resulting pair in echoRef before calling onCommit: if the pair
  // that lands equals that echo, this change is our own — the commit
  // paths already managed text and error for it, so the echo is
  // consumed and nothing else happens (a sitting invalid entry in the
  // other field, and its error, survive). Any other landing — an
  // external action, or a preset batched with an own commit whose pair
  // differs from the echo — is treated as external: unfocused fields
  // re-sync to their committed values and the error is recomputed from
  // the post-sync texts (a focused field keeps its current text).
  const echoRef = useRef<[string, string] | null>(null)
  useEffect(() => {
    const pair: [string, string] = [dateFrom, dateTo]
    if (echoRef.current && pair[0] === echoRef.current[0] && pair[1] === echoRef.current[1]) {
      echoRef.current = null
      return
    }
    echoRef.current = null
    const nextFrom = focusedRef.current !== 'dateFrom' ? isoToAu(dateFrom) : textFrom
    const nextTo = focusedRef.current !== 'dateTo' ? isoToAu(dateTo) : textTo
    if (focusedRef.current !== 'dateFrom') setTextFrom(nextFrom)
    if (focusedRef.current !== 'dateTo') setTextTo(nextTo)
    setError(pairError(nextFrom, nextTo, dateFrom, dateTo))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, externalDeps)
  // The echo suppresses the external-action effect only on the commit's
  // own landing render: this every-render effect, declared after the
  // externalDeps effect, retires it on that render, and handleBlur
  // retires it too — so an echo left by a commit that produced no
  // render (possible on Local, whose commits do not rebuild a filters
  // object) is gone before any later external action can be masked.
  // No dependency array: this runs after every render.
  useEffect(() => {
    echoRef.current = null
  })
  const textFor = (field: 'dateFrom' | 'dateTo') => (field === 'dateFrom' ? textFrom : textTo)
  const setTextFor = (field: 'dateFrom' | 'dateTo', value: string) =>
    field === 'dateFrom' ? setTextFrom(value) : setTextTo(value)
  const attemptCommit = (field: 'dateFrom' | 'dateTo', iso: string, newText: string) => {
    const otherField = field === 'dateFrom' ? 'dateTo' : 'dateFrom'
    const otherIso = otherField === 'dateFrom' ? dateFrom : dateTo
    const nextTextFrom = field === 'dateFrom' ? newText : textFrom
    const nextTextTo = field === 'dateTo' ? newText : textTo
    if (otherIso && ((field === 'dateFrom' && iso > otherIso) || (field === 'dateTo' && iso < otherIso))) {
      setError(pairError(nextTextFrom, nextTextTo, dateFrom, dateTo))
      return
    }
    const intendedFrom = field === 'dateFrom' ? iso : dateFrom
    const intendedTo = field === 'dateTo' ? iso : dateTo
    echoRef.current = [intendedFrom, intendedTo]
    onCommit(field, iso)
    setError(pairError(nextTextFrom, nextTextTo, intendedFrom, intendedTo))
  }
  const handleChange = (field: 'dateFrom' | 'dateTo', raw: string) => {
    const result = typedAuDate(raw)
    setTextFor(field, result.text)
    if (result.text === '') {
      const nextTextFrom = field === 'dateFrom' ? '' : textFrom
      const nextTextTo = field === 'dateTo' ? '' : textTo
      const intendedFrom = field === 'dateFrom' ? '' : dateFrom
      const intendedTo = field === 'dateTo' ? '' : dateTo
      echoRef.current = [intendedFrom, intendedTo]
      onCommit(field, '')
      setError(pairError(nextTextFrom, nextTextTo, intendedFrom, intendedTo))
    } else if (result.iso) attemptCommit(field, result.iso, result.text)
  }
  const handleBlur = () => {
    focusedRef.current = null
    // Retire the echo on blur: an echo may only suppress the
    // external-action effect on the render where its own commit lands;
    // that render's effects always flush before a blur is dispatched,
    // and every pointer/keyboard path to an external action blurs the
    // focused field first — so retiring the echo here guarantees a
    // no-render commit's echo cannot survive to mask a later external
    // action.
    echoRef.current = null
    setError(pairError(textFrom, textTo, dateFrom, dateTo))
  }
  return (
    <>
      <div className="mt-3 grid grid-cols-2 gap-2.5">
        {(
          [
            ['dateFrom', 'From', 'From date'],
            ['dateTo', 'To', 'To date'],
          ] as const
        ).map(([field, label, ariaLabel]) => (
          <label key={field} className="block min-w-0">
            <span className="mb-1 block text-xs font-semibold text-muted-foreground">{label}</span>
            <span className="relative block">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="dd/mm/yyyy"
                aria-label={ariaLabel}
                value={textFor(field)}
                onFocus={() => {
                  focusedRef.current = field
                }}
                onBlur={handleBlur}
                onChange={(e) => handleChange(field, e.target.value)}
                className={cn(
                  'vp-date-input block h-9 w-full min-w-0 max-w-full rounded-[10px] border border-input bg-background px-2 pr-8 text-xs text-foreground sm:px-2.5',
                  error && 'border-destructive',
                )}
              />
              <Calendar className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            </span>
          </label>
        ))}
      </div>
      {error ? <p className="mt-2 text-xs text-destructive">Dates need dd/mm/yyyy — e.g. 05/12/2026.</p> : null}
    </>
  )
}

/**
 * The When group: with a `lead` supplied (both browse surfaces), the
 * one "when?" model — Day / Night / Weekend / Pick a date as the
 * first row, then This Week / This Month presets and the from–to
 * range. Without a lead, the legacy time-of-day choices (the same
 * value the board highlights, via `when`/`onWhen`) render instead.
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
  lead,
  leadExtra,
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
  /**
   * The one "when?" model (audit v3 H2): Day / Night / Weekend as the
   * When section's first row, supplied by the surface that owns the
   * plan state. When present, the old duplicate time-of-day set
   * (Now & next / Next 60 min / Full day) and the This Weekend preset
   * chip are NOT rendered — the lead row's Weekend is that preset —
   * leaving This Week / This Month and the From/To range below it.
   */
  lead?: WhenLeadChoice[]
  /** The Pick-a-date calendar trigger, rendered as the lead row's last chip. */
  leadExtra?: ReactNode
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
      {lead ? (
        <>
          <div className="flex flex-wrap gap-1.5">
            {lead.map((p) => (
              <MenuChip key={p.key} tone={tone} active={p.active} onClick={p.onClick}>
                {p.label}
              </MenuChip>
            ))}
            {leadExtra}
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {DATE_PRESETS.filter((p) => p.key !== 'weekend').map((p) => (
              <MenuChip key={p.key} tone={tone} active={filters.datePreset === p.key} onClick={() => pickPreset(p.key)}>
                {p.label}
              </MenuChip>
            ))}
          </div>
        </>
      ) : (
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
      )}
      {separated ? (
        <>
          <div className="mt-3.5 border-t border-border" />
          <p className="mt-3 text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">Date range</p>
        </>
      ) : null}
      <DateRangeFields
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        externalDeps={[filters]}
        onCommit={(field, iso) => onChange({ ...filters, [field]: iso, datePreset: '' })}
      />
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
 * The Category group: a styles well for every picked category at once
 * (the category picks themselves live in the chip row above the panel).
 * Styles are a multi-select — several in one category, and across
 * categories, together — and a category's well stays open while its
 * category stays picked, so a pick in one well never folds another
 * away. Unpicking a category drops its styles with it (see
 * withCategories). Renders nothing when no picked category has styles.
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
  if (!wells.length) return null
  return (
    <div className="mt-5">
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
          className={cn(
            'mt-2 flex min-h-11 w-full items-center gap-1.5 py-1.5 text-left text-sm font-semibold text-foreground',
            tone === 'panel' && 'rounded-[10px] border border-input bg-background px-3',
          )}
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

/**
 * The filter panel's footer: the Apply commit point, with Reset
 * beside it as a text button. The browse surfaces stage the panel's
 * edits (owner direction, 2026-12-09): nothing the panel holds
 * changes the board until Apply commits it, so when a surface stages
 * (onApply supplied) the footer always renders while the panel is
 * open — Apply is the visible proof the staged edits have landed,
 * and tapping it closes the panel. Reset renders ONLY when the
 * staged state differs from the surface's default (audit v3 H2: in
 * the default state there is nothing to reset), and it returns the
 * STAGED state to that default — the board itself follows only when
 * the reset is applied, like any other staged edit. A surface that
 * does not stage (no onApply) keeps the old footer's behaviour:
 * Reset alone, rendered only outside the default state. DOM order
 * is Reset then Apply in both layouts, so keyboard order matches
 * the visual order (Reset above on a phone, left of Apply on
 * desktop).
 */
export function PanelResetFooter({ showReset, onReset, onApply }: { showReset?: boolean; onReset?: () => void; onApply?: () => void }) {
  const reset = showReset && onReset ? (
    <button type="button" onClick={onReset} className="self-end text-sm font-semibold text-muted-foreground underline hover:text-foreground sm:self-auto">
      Reset
    </button>
  ) : null
  if (!onApply) {
    if (!reset) return null
    return <div className="mt-5 flex justify-end border-t border-border pt-3">{reset}</div>
  }
  return (
    <div className="mt-5 flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-end sm:gap-3">
      {reset}
      <button
        type="button"
        onClick={onApply}
        className="inline-flex h-11 w-full items-center justify-center rounded-full bg-primary px-5 text-sm font-semibold text-on-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 sm:w-auto"
      >
        Apply filters
      </button>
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
 * Local's own facets — its When section with the same From–To date
 * range, the Free only and LGBTIQ+ toggle rows, and its listings'
 * suburbs in place of the board's area catalogue. Local types are
 * picked in the chip row above the panel, not in the panel. The When
 * section's first row is the one "when?" model (audit v3 H2), the
 * same lead the board's panel carries: Day / Night / Weekend /
 * Pick a date, supplied via `lead`/`leadExtra`; This Weekend is the
 * lead row's Weekend, so the preset row below it keeps only
 * This Week / This Month.
 * Local types carry no per-item styles, so there is no styles well.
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
  lead,
  leadExtra,
  showReset,
  onReset,
  onApply,
  omitFooter,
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
  /** The one "when?" model lead row (Day / Night / Weekend), as on the board's panel. */
  lead?: WhenLeadChoice[]
  /** The Pick-a-date calendar trigger, the lead row's last chip. */
  leadExtra?: ReactNode
  /** Render the panel footer's Reset text button — only when state ≠ default. */
  showReset?: boolean
  onReset?: () => void
  /** Commit the panel's staged edits and close the panel (the footer's Apply button). */
  onApply?: () => void
  /** Skip the in-panel footer: the phone sheet (FilterSheet) renders the same footer pinned at its own foot. */
  omitFooter?: boolean
}) {
  const rangeActive = !!(dateFrom && dateTo)
  // The Area chips present A–Z (sortAreasAZ), whatever order the feed
  // supplied them in; the picked suburb's membership reads the same set.
  const orderedSuburbs = sortAreasAZ(suburbs)
  // Local's parent setters bail when a pick writes the value already
  // held (re-picking the active preset in Local's default state, All
  // Areas over no suburb), which would otherwise give DateRangeFields
  // no signal that an external action happened; the panel therefore
  // bumps its own action tick on every panel-originated pick and
  // passes it in externalDeps.
  const [actionTick, setActionTick] = useState(0)
  const bumpTick = () => setActionTick((t) => t + 1)
  return (
    <div className="rounded-2xl bg-muted px-3.5 py-3 pb-4 sm:px-[18px] sm:pb-[18px] sm:pt-3.5">
      <div>
        <MenuGroupLabel>When</MenuGroupLabel>
        {lead ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {lead.map((choice) => (
                <MenuChip key={choice.key} tone="panel" active={choice.active} onClick={() => { bumpTick(); choice.onClick() }}>
                  {choice.label}
                </MenuChip>
              ))}
              {leadExtra}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {LOCAL_DATE_PRESETS.filter((preset) => preset.key !== 'weekend').map((preset) => (
                <MenuChip key={preset.key} tone="panel" active={!rangeActive && when === preset.when} onClick={() => { bumpTick(); onPreset(preset.key) }}>
                  {preset.label}
                </MenuChip>
              ))}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {LOCAL_DATE_PRESETS.map((preset) => (
              <MenuChip key={preset.key} tone="panel" active={!rangeActive && when === preset.when} onClick={() => { bumpTick(); onPreset(preset.key) }}>
                {preset.label}
              </MenuChip>
            ))}
          </div>
        )}
        <div className="mt-3.5 border-t border-border" />
        <p className="mt-3 text-xs font-bold uppercase tracking-[0.12em] text-muted-foreground">Date range</p>
        <DateRangeFields
          dateFrom={dateFrom}
          dateTo={dateTo}
          externalDeps={[actionTick, when, suburb, isFree, isLGBTI, pickedTypes]}
          onCommit={(field, iso) => (field === 'dateFrom' ? onRange(iso, dateTo) : onRange(dateFrom, iso))}
        />
      </div>
      <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
        <ToggleRow label="Free only" checked={isFree} onCheckedChange={(v) => onToggle('isFree', v)} />
        <ToggleRow label="LGBTIQ+ events" checked={isLGBTI} onCheckedChange={(v) => onToggle('isLGBTI', v)} />
      </div>
      {suburbs.length > 0 || suburb ? (
        <div className="mt-5">
          <MenuGroupLabel>Area</MenuGroupLabel>
          <div className="flex flex-wrap gap-1.5">
            <MenuChip tone="panel" active={!suburb} onClick={() => { bumpTick(); onSuburb('') }}>
              All Areas
            </MenuChip>
            {suburb && !suburbs.includes(suburb) ? (
              <MenuChip tone="panel" active onClick={() => { bumpTick(); onSuburb('') }}>
                {suburb}
              </MenuChip>
            ) : null}
            {orderedSuburbs.map((s) => (
              <MenuChip key={s} tone="panel" active={suburb === s} onClick={() => { bumpTick(); onSuburb(suburb === s ? '' : s) }}>
                {s}
              </MenuChip>
            ))}
          </div>
        </div>
      ) : null}
      {omitFooter ? null : <PanelResetFooter showReset={showReset} onReset={onReset} onApply={onApply} />}
    </div>
  )
}

/**
 * The full filter menu as one panel in the section's muted-panel style:
 * When, the toggles, Category and Area, with no header row — the
 * sticky row's Filters button carries the active count and is what
 * closes the panel; the panel footer carries Apply (the commit point
 * for the surface's staged edits) and Reset as a text button,
 * rendered only when state ≠ default (audit v3 H2). One panel serves
 * every surface, phone and desktop alike.
 */
export function FilterMenuPanel({
  filters,
  onChange,
  when,
  onWhen,
  city,
  lead,
  leadExtra,
  showReset,
  onReset,
  onApply,
  omitFooter,
}: {
  filters: FilterState
  onChange: (filters: FilterState) => void
  when: '' | TimeWindow
  onWhen: (when: TimeWindow) => void
  city: string
  /** The one "when?" model lead row (Day / Night / Weekend) for the When section. */
  lead?: WhenLeadChoice[]
  /** The Pick-a-date calendar trigger, the lead row's last chip. */
  leadExtra?: ReactNode
  /** Render the panel footer's Reset text button — only when state ≠ default. */
  showReset?: boolean
  onReset?: () => void
  /** Commit the panel's staged edits and close the panel (the footer's Apply button). */
  onApply?: () => void
  /** Skip the in-panel footer: the phone sheet (FilterSheet) renders the same footer pinned at its own foot. */
  omitFooter?: boolean
}) {
  const update = (partial: Partial<FilterState>) => onChange({ ...filters, ...partial })
  return (
    <div className="rounded-2xl bg-muted px-3.5 py-3 pb-4 sm:px-[18px] sm:pb-[18px] sm:pt-3.5">
      <WhenMenu filters={filters} onChange={onChange} when={when} onWhen={onWhen} tone="panel" city={city} lead={lead} leadExtra={leadExtra} />
      <div className="mt-5 flex flex-wrap gap-x-6 gap-y-3">
        <ToggleRow label="Free only" checked={filters.isFree} onCheckedChange={(v) => update({ isFree: v })} />
        <ToggleRow label="LGBTIQ+ events" checked={filters.isLGBTI} onCheckedChange={(v) => update({ isLGBTI: v })} />
      </div>
      <CategoryMenu filters={filters} onChange={onChange} />
      <div className="mt-5">
        <AreaMenu city={city} value={filters.suburb} onPick={(v) => update({ suburb: v })} tone="panel" />
      </div>
      {omitFooter ? null : <PanelResetFooter showReset={showReset} onReset={onReset} onApply={onApply} />}
    </div>
  )
}

/**
 * The phone container for the filter panel (owner pick, 2026-12-10 —
 * Option A of the sticky-filter pop-out pack): below the md
 * breakpoint the panel opens as a bottom sheet over the page instead
 * of expanding inline, so Filters behaves the same at the top of the
 * board and deep in the list — the page behind never moves, the panel
 * scrolls inside the sheet, and the panel's own footer (Reset +
 * Apply) stays pinned at the sheet's foot. The shell is the shared
 * BottomSheet — the install guide's sheet: same handle, scrim and
 * drag-down gesture — surfaced in the panel's own muted tone, so the
 * panel reads as one surface. The desktop mount keeps the inline
 * panel, untouched. Staged semantics stay the parents' own: every
 * exit from the sheet (backdrop tap, drag-down, Escape, the close
 * button) routes through onDiscard, exactly like closing the inline
 * panel; Apply is the footer's button, unchanged.
 */
export function FilterSheet({
  open,
  onDiscard,
  onCloseAutoFocus,
  footer,
  children,
}: {
  open: boolean
  /** Drop the staged edits and close — every sheet exit lands here. */
  onDiscard: () => void
  /** Restore focus on close (the parents point it at their Filters button). */
  onCloseAutoFocus?: (event: Event) => void
  /** The panel's own footer (PanelResetFooter), pinned at the sheet's foot. */
  footer: ReactNode
  children: ReactNode
}) {
  // The panel's two mounts split at the md breakpoint: the desktop
  // mount is CSS-hidden below it, but the sheet is portalled out of
  // any wrapper, so this mount reads the breakpoint from the viewport
  // instead of CSS — the same (min-width: 768px) query the desktop
  // mount's CSS answers, negated, so the two mounts stay exactly
  // complementary at every fractional width. Crossing it mid-session
  // swaps the container and keeps the session — the staged snapshot
  // lives in the parent, not in either mount.
  const [isPhone, setIsPhone] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)')
    const onChange = () => setIsPhone(!mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  // The sheet's scrim has to cover map cards, chips and markers, which
  // paint above the overlay's z-50 — the same lift Ask and Menu get
  // from their html classes in bottom-nav.css.
  useEffect(() => {
    if (!open || !isPhone) return
    document.documentElement.classList.add('vp-filter-open')
    return () => { document.documentElement.classList.remove('vp-filter-open') }
  }, [open, isPhone])
  if (!isPhone) return null
  return (
    <BottomSheet
      open={open}
      onOpenChange={(next) => { if (!next) onDiscard() }}
      title="Filters"
      descriptionClassName="sr-only"
      description="Filter by when, category and area. Nothing changes until you tap Apply filters — closing the sheet discards your edits."
      className="vp-filter-sheet bg-muted"
      focusTitleOnOpen
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {children}
      </div>
      <div className="shrink-0 px-3.5 [&>*]:mt-0">{footer}</div>
    </BottomSheet>
  )
}
