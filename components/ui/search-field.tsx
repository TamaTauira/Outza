'use client'

import type { ReactNode } from 'react'
import { SearchBar } from '@/components/search-bar'
import { cn } from '@/lib/utils'

/** Board and map search. Same bar as the hero, at the 44px control height, with no submit button. */
export function SearchField({
  id = 'vp-search-field',
  value,
  onChange,
  placeholder,
  label,
  onClear,
  list,
  trailing,
  soft = false,
  className,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
  onClear?: () => void
  list?: string
  trailing?: ReactNode
  soft?: boolean
  /** Extra classes for the bar's form element, merged after the soft treatment — a cramped host (the browse sticky row) uses this to keep the field on one line at phone width. */
  className?: string
}) {
  return (
    <SearchBar
      id={id}
      value={value}
      onChange={onChange}
      onSubmit={(event) => event.preventDefault()}
      placeholder={placeholder}
      label={label}
      icon="search"
      size="md"
      tone="theme"
      hideSubmit
      list={list}
      onClear={onClear && value ? onClear : undefined}
      trailing={trailing}
      className={cn(soft ? 'bg-muted shadow-none ring-0' : undefined, className)}
    />
  )
}
