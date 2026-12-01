import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/utils'

const PAD = { sm: 'p-card-sm', md: 'p-card', lg: 'p-card-lg' } as const
const RADIUS = { card: 'rounded-card', hero: 'rounded-hero' } as const
const TONE = {
  card: 'border border-border bg-card text-card-foreground shadow-vp-sm',
  muted: 'bg-muted text-foreground',
  dark: 'bg-[var(--vp-banner)] text-[var(--vp-text-primary)]',
  dashed: 'border border-dashed border-border bg-muted/40 text-foreground',
} as const

/** The one card surface. Card radius and shared padding by default; the
 * hero radius is for surfaces that sit in the hero/action-card family. */
export function Surface({
  pad = 'md',
  tone = 'card',
  radius = 'card',
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & {
  pad?: keyof typeof PAD
  tone?: keyof typeof TONE
  radius?: keyof typeof RADIUS
  children?: ReactNode
}) {
  return (
    <div className={cn(RADIUS[radius], PAD[pad], TONE[tone], className)} {...props}>
      {children}
    </div>
  )
}
