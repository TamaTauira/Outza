'use client'

import { useEffect, useRef, useState } from 'react'
import { formatTimeText, parseTimeText } from '@/lib/promoter-listing'

/**
 * A time field you can type or paste into (PRO-06). The stored value stays
 * HH:MM; the field shows it the way the site writes times ("7:30 pm").
 * Text that does not read as a time snaps back to the stored value on blur
 * rather than being saved as something else.
 */
export function TimeField({ value, onChange, className, ariaLabel }: { value: string; onChange: (value: string) => void; className?: string; ariaLabel?: string }) {
  const [text, setText] = useState(() => formatTimeText(value))
  const external = useRef(value)
  useEffect(() => {
    if (value !== external.current) {
      external.current = value
      setText(formatTimeText(value))
    }
  }, [value])
  return (
    <input
      type="text"
      autoComplete="off"
      placeholder="7:30 pm"
      aria-label={ariaLabel}
      value={text}
      onChange={(e) => {
        const next = e.target.value
        setText(next)
        if (!next.trim()) { external.current = ''; onChange(''); return }
        const parsed = parseTimeText(next)
        if (parsed !== null) { external.current = parsed; onChange(parsed) }
      }}
      onBlur={() => {
        const parsed = parseTimeText(text)
        setText(parsed !== null ? formatTimeText(parsed) : formatTimeText(value))
      }}
      className={className}
    />
  )
}
