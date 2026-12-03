'use client'

import { useState } from 'react'
import { X, Filter, ChevronDown, ChevronUp, Flag } from 'lucide-react'
import { CATEGORIES, knownCategories, sortAreasAZ, withCategories } from '@/lib/categories'
import { localWeekendRange } from '@/lib/au-date'
import { CITY_NAMES, cityDef } from '@/lib/cities'
import { weekendRange } from '@/lib/seo'
import type { TimeWindow } from '@/lib/board'
import { cn } from '@/lib/utils'

export interface FilterState {
  category: string
  categories: string[]
  subTags: string[]
  suburb: string
  isFree: boolean
  isLGBTI: boolean
  dateFrom: string
  dateTo: string
  datePreset: string
}

interface FilterPanelProps {
  filters: FilterState
  onChange: (filters: FilterState) => void
  onClose?: () => void
  isMobile?: boolean
  /** Same time-of-day value the board highlights, so the drawer cannot say something else. */
  when?: '' | TimeWindow
  onWhen?: (when: TimeWindow) => void
  /** Suburbs for the selected city. Empty hides the area list (never Sydney's list for another city). */
  areas?: string[]
  /** Area groupings (region boards) listed above the suburbs in their own optgroup. Also present in `areas`. */
  groups?: string[]
}

const WHEN_CHOICES: { key: TimeWindow; label: string }[] = [
  { key: 'now', label: 'Now & next' },
  { key: 'hour', label: 'Next 60 min' },
  { key: 'all', label: 'Full day' },
]

/**
 * The date range a When preset names, from today. Shared with the embedded
 * filter menu so both surfaces compute a preset the same way. With a city
 * (the board's filter menu passes its own), the weekend preset is the
 * board's own weekendRange in that city's timezone — the identical range
 * the When bar's Weekend segment sets, so the two controls can never name
 * different days. Without a city, localWeekendRange applies the same
 * day-of-week semantics on the visitor's own calendar. The hand-rolled
 * weekend math this replaced ran Sat–Mon on a Saturday, and on a Sunday
 * named the coming Fri–Sun while the bar's weekend was the Sunday alone.
 */
export function datePresetRange(preset: string, cityName?: string): { dateFrom: string; dateTo: string } {
  const now = new Date()
  let from = ''
  let to = ''

  if (preset === 'weekend') {
    if (cityName && CITY_NAMES.includes(cityName)) {
      const range = weekendRange(cityDef(cityName), now)
      from = range.from
      to = range.to
    } else {
      const range = localWeekendRange(now)
      from = range.dateFrom
      to = range.dateTo
    }
  } else if (preset === 'week') {
    const end = new Date(now)
    end.setDate(now.getDate() + 7)
    from = now.toISOString().split('T')[0] ?? ''
    to = end.toISOString().split('T')[0] ?? ''
  } else if (preset === 'month') {
    const end = new Date(now)
    end.setDate(now.getDate() + 30)
    from = now.toISOString().split('T')[0] ?? ''
    to = end.toISOString().split('T')[0] ?? ''
  }

  return { dateFrom: from, dateTo: to }
}

export function FilterPanel({ filters, onChange, onClose, isMobile, when = '', onWhen, areas = [], groups = [] }: FilterPanelProps) {
  const [expandedCat, setExpandedCat] = useState<string>(filters.category)

  const update = (partial: Partial<FilterState>) => {
    onChange({ ...filters, ...partial })
  }

  const clearAll = () => {
    onChange({
      category: '', categories: [], subTags: [], suburb: '',
      isFree: false, isLGBTI: false,
      dateFrom: '', dateTo: '', datePreset: '',
    })
  }

  const picked = knownCategories(filters.categories?.length ? filters.categories : filters.category ? [filters.category] : [])
  const activeCount = [picked.length ? 'types' : '', filters.subTags?.length ? 'styles' : '', filters.suburb, filters.isFree, filters.isLGBTI, filters.datePreset || filters.dateFrom].filter(Boolean).length

  const setDatePreset = (preset: string) => {
    update({ datePreset: preset, ...datePresetRange(preset) })
  }

  return (
    <div className={cn('bg-card rounded-xl p-4 space-y-5', isMobile && 'pb-8')}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Filter className="w-4 h-4 text-muted-foreground" />
          <h3 className="font-display font-semibold text-sm">Filters</h3>
          {activeCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-primary text-primary-foreground text-xs font-bold">{activeCount}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {activeCount > 0 && (
            <button onClick={clearAll} className="text-xs text-muted-foreground hover:text-foreground underline">Clear all</button>
          )}
          {onClose && (
            <button type="button" onClick={onClose} className="p-1 hover:bg-muted rounded" aria-label="Close filters"><X className="w-4 h-4" /></button>
          )}
        </div>
      </div>

      {/* Date presets */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">When</p>
        <div className="flex flex-wrap gap-1.5">
          {onWhen && WHEN_CHOICES.map((p) => (
            <button
              key={p.key}
              onClick={() => onWhen(p.key)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-medium transition-all',
                when === p.key ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground hover:bg-muted/80'
              )}
            >
              {p.label}
            </button>
          ))}
          {[{ key: 'weekend', label: 'This Weekend' }, { key: 'week', label: 'This Week' }, { key: 'month', label: 'This Month' }].map((p) => (
            <button
              key={p.key}
              onClick={() => setDatePreset(filters.datePreset === p.key ? '' : p.key)}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-medium transition-all',
                filters.datePreset === p.key
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-foreground hover:bg-muted/80'
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="date"
            value={filters.dateFrom}
            onChange={(e) => update({ dateFrom: e.target.value, datePreset: '' })}
            className="w-full min-w-0 max-w-full px-2 py-1.5 rounded-lg border border-input bg-background text-xs"
          />
          <input
            type="date"
            value={filters.dateTo}
            onChange={(e) => update({ dateTo: e.target.value, datePreset: '' })}
            className="w-full min-w-0 max-w-full px-2 py-1.5 rounded-lg border border-input bg-background text-xs"
          />
        </div>
      </div>

      {/* Toggles */}
      <div className="space-y-2">
        <button
          onClick={() => update({ isFree: !filters.isFree })}
          className={cn(
            'w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-all',
            filters.isFree ? 'bg-free/15 text-free border border-free/30' : 'bg-muted text-foreground hover:bg-muted/80'
          )}
        >
          <span>Free only</span>
          <span className="text-xs">{filters.isFree ? 'On' : 'Off'}</span>
        </button>

        <button
          onClick={() => update({ isLGBTI: !filters.isLGBTI })}
          className={cn(
            'w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-all',
            filters.isLGBTI
              ? 'rainbow-bg text-white border-0'
              : 'bg-muted text-foreground hover:bg-muted/80'
          )}
        >
          <span>LGBTIQ+ events</span>
          <span className="text-xs">{filters.isLGBTI ? 'On' : 'Off'}</span>
        </button>
      </div>

      {/* Categories */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Category</p>
        <div className="space-y-1">
          {CATEGORIES.map((cat) => (
            <div key={cat.name}>
              <button
                onClick={() => {
                  const next = picked.includes(cat.name) ? picked.filter((n) => n !== cat.name) : [...picked, cat.name]
                  onChange(withCategories(filters, next))
                  setExpandedCat(next.length === 1 && next[0] === cat.name ? cat.name : '')
                }}
                aria-pressed={picked.includes(cat.name)}
                className={cn(
                  'w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-all',
                  picked.includes(cat.name)
                    ? 'bg-primary/15 text-primary'
                    : 'hover:bg-muted text-foreground'
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: cat.color }} />
                  {cat.name}
                </span>
                {cat.subTags.length > 0 && (
                  picked.length === 1 && picked[0] === cat.name ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />
                )}
              </button>

              {picked.length === 1 && picked[0] === cat.name && expandedCat === cat.name && (
                <div className="pl-5 pt-1 pb-1 flex flex-wrap gap-1">
                  {cat.subTags.map((tag) => (
                    <button
                      key={tag}
                      onClick={() => update({ subTags: filters.subTags?.includes(tag) ? filters.subTags.filter((t) => t !== tag) : [...(filters.subTags ?? []), tag] })}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                        filters.subTags?.includes(tag)
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-muted/60 text-foreground hover:bg-muted'
                      )}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {areas.length > 0 && (
      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Area</p>
        <select
          value={areas.includes(filters.suburb) ? filters.suburb : ''}
          onChange={(e) => update({ suburb: e.target.value })}
          className="w-full px-3 py-2 rounded-lg border border-input bg-background text-sm"
        >
          <option value="">All Areas</option>
          {groups.length > 0 ? (
            <>
              <optgroup label="Areas">
                {groups.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </optgroup>
              <optgroup label="Suburbs">
                {sortAreasAZ(areas.filter((s) => !groups.includes(s))).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </optgroup>
            </>
          ) : sortAreasAZ(areas).map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </div>
      )}
    </div>
  )
}
