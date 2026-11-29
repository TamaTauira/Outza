'use client'

import { formatTimeText, parseTimeText } from '@/lib/promoter-listing'

/**
 * A time field you can type or paste into (PRO-06). The field holds the
 * text exactly as typed; the parent parses it with parseTimeText when the
 * form is saved and refuses text that does not read as a time, so what is
 * on screen is always what gets saved. On blur a readable time is shown
 * back the way the site writes times ("7:30 pm"). The stored value stays
 * HH:MM. The native time input this replaces could not be typed or pasted
 * into as text and showed "--" for minutes until they were typed.
 */
export function TimeField({ value, onChange, className, ariaLabel, invalid }: { value: string; onChange: (value: string) => void; className?: string; ariaLabel?: string; invalid?: boolean }) {
  return (
    <input
      type="text"
      autoComplete="off"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      placeholder="7:30 pm"
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => {
        const parsed = parseTimeText(value)
        if (parsed !== null) onChange(formatTimeText(parsed))
      }}
      className={invalid ? `${className ?? ''} border-destructive` : className}
    />
  )
}
