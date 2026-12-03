import { LayoutGrid } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * The category chip of the browse filter bars: a 44px-minimum pill (audit
 * v3 H10: 10px vertical padding, min-height 44px) carrying the
 * category's icon in its brand colour, the active one carrying the one
 * selected treatment shared by every pill, chip and segmented control
 * (R-55): brand orange with near-black ink at weight 600. First built for Explore's "Browse everything" header and shared
 * from here so every browse surface (Explore, Local, the map) renders the
 * one chip treatment instead of per-page copies.
 */
export function CategoryChip({ active, onClick, label, Icon, color }: { active: boolean; onClick: () => void; label: string; Icon?: typeof LayoutGrid; color?: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-2.5 text-sm transition-colors',
        active ? 'bg-primary font-semibold text-on-primary' : 'text-foreground'
      )}
    >
      {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" style={color ? { color } : undefined} /> : null}
      {label}
    </button>
  )
}
