import type { ReactNode } from 'react'
import { PageHeader } from '@/components/layout/page-header'
import { PageHeading } from '@/components/page-heading'
import { Surface } from '@/components/ui/surface'
import { cn } from '@/lib/utils'

/**
 * The admin kit. Every admin page is built from these pieces so the whole
 * section reads as one product: one header, one section rhythm, one stat
 * card, one table, one empty state, and the shared Button for every action.
 * Width and page padding live in app/admin/layout.tsx — pages never set
 * their own max-width.
 */

/** Page header for every admin page: "Admin" eyebrow, shared title scale. */
export function AdminHeader({
  title,
  lede,
  actions,
}: {
  title: string
  lede?: ReactNode
  actions?: ReactNode
}) {
  return <PageHeader eyebrow="Admin" title={title} lede={lede} actions={actions} />
}

/** A titled block of a page, on the shared section rhythm. */
export function AdminSection({
  title,
  lede,
  actions,
  className,
  children,
}: {
  title: string
  lede?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cn('mt-10', className)}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <PageHeading as="h2" variant="section">
            {title}
          </PageHeading>
          {lede ? <p className="mt-1 text-sm text-muted-foreground">{lede}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

/** The one stat card: label, big tabular value, optional note. */
export function AdminStat({
  label,
  value,
  note,
}: {
  label: string
  value: ReactNode
  note?: ReactNode
}) {
  return (
    <Surface pad="sm" className="min-h-[6.5rem]">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-2 font-display text-3xl font-bold tabular-nums tracking-tight">{value}</p>
      {note ? <p className="mt-1 text-xs text-muted-foreground">{note}</p> : null}
    </Surface>
  )
}

/** The one empty state: a muted surface with a single quiet line. */
export function AdminEmpty({ children }: { children: ReactNode }) {
  return (
    <Surface tone="muted">
      <p className="text-sm text-muted-foreground">{children}</p>
    </Surface>
  )
}

/** Card classes for elements that cannot be a Surface div (li, form). */
export const adminCardClass = 'rounded-card border border-border bg-card text-card-foreground shadow-vp-sm'

/**
 * The one admin table: shared cell padding, quiet uppercase-free headers,
 * hairline rows, tabular numerics. Wrap in AdminTableShell for the card
 * frame and horizontal scroll on narrow screens.
 */
export const adminTh = 'px-3 py-2.5 text-left text-xs font-medium text-muted-foreground'
export const adminThNum = 'px-3 py-2.5 text-right text-xs font-medium text-muted-foreground'
export const adminTd = 'px-3 py-2.5 align-top'
export const adminTdNum = 'px-3 py-2.5 align-top text-right tabular-nums'
export const adminRow = 'border-t border-border'

export function AdminTableShell({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('overflow-x-auto', adminCardClass, className)}>
      <table className="w-full text-sm">{children}</table>
    </div>
  )
}

const BADGE_TONES = {
  ok: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300',
  warn: 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-300',
  bad: 'bg-red-100 text-red-800 dark:bg-red-500/15 dark:text-red-300',
  neutral: 'bg-muted text-muted-foreground',
} as const

/** Small status pill with theme-aware tones (the admin semantic colours). */
export function AdminBadge({
  tone = 'neutral',
  children,
}: {
  tone?: keyof typeof BADGE_TONES
  children: ReactNode
}) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold', BADGE_TONES[tone])}>
      {children}
    </span>
  )
}

/** The one text-input recipe for admin forms. */
export const adminInputClass =
  'h-11 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground'
