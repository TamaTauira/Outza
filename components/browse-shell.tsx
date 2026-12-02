import type { ReactNode, Ref } from 'react'
import { cn } from '@/lib/utils'

/**
 * The browse shell: the embedded panel every browse surface sits in —
 * one rounded card holding the header row, the filter bar, the count
 * line and the Board/List/Map content. Discover's "Browse everything"
 * established the treatment; the Local browse section consumes the same
 * shell, so the browse surfaces are one implementation with two data
 * configurations rather than two lookalikes.
 */
export function BrowsePanel({ id, panelRef, className, clip = false, children }: {
  id?: string
  panelRef?: Ref<HTMLDivElement>
  className?: string
  /**
   * Clip the panel's corners with overflow:clip instead of
   * overflow:hidden. The two clip identically, but hidden makes the
   * panel a scroll container, which stops position:sticky descendants
   * pinning to the viewport — Discover's day heads have never pinned
   * inside its panel for that reason, while Local's do (its shells
   * used [overflow:clip] for exactly this). Each surface keeps the
   * treatment its sticky behaviour was built on.
   */
  clip?: boolean
  children: ReactNode
}) {
  return (
    <div ref={panelRef} id={id} className={cn('rounded-3xl bg-card shadow-[var(--vp-shadow-md)]', clip ? '[overflow:clip]' : 'overflow-hidden', className)}>
      {children}
    </div>
  )
}

/**
 * The browse panel's header row: the section title and its
 * updated/city line on the left; the view toggle — and any extra
 * actions a surface keeps beside it — on the right. The arrangement is
 * Discover's "Browse everything" header, shared verbatim.
 */
export function BrowseHeader({ title, freshLine, headingId, headingTabIndex, headingClassName, children }: {
  title: ReactNode
  freshLine: string
  headingId?: string
  headingTabIndex?: number
  headingClassName?: string
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4">
      <div className="min-w-0">
        <h2 id={headingId} tabIndex={headingTabIndex} className={cn('font-display text-h2', headingClassName)}>
          {title}
        </h2>
        <p className="mt-0.5 text-xs leading-tight text-muted-foreground" title={freshLine}>
          {freshLine}
        </p>
      </div>
      {children}
    </div>
  )
}
