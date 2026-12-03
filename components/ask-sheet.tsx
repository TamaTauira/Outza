'use client'

import dynamic from 'next/dynamic'
import { useEffect } from 'react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { runAskPop } from '@/components/ask-pop'
import type { SearchHints } from '@/lib/search-hints'

const AiSearchBar = dynamic(
  () => import('@/components/ai-search-bar').then((m) => m.AiSearchBar),
  { ssr: false, loading: () => <p className="text-sm text-muted-foreground">Opening Ask…</p> },
)

/** Ask, from every page. Phones dock it on the nav. Desktop centres it. */
export function AskSheet({
  open,
  onOpenChange,
  city,
  today,
  queryRequest,
  returnFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  city: string
  today: string
  queryRequest?: { id: number; text: string; hints?: SearchHints; fillOnly?: boolean } | null
  returnFocus?: () => void
}) {
  // First focus lands on the sheet's heading (BottomSheet's
  // focusTitleOnOpen), never on the close button: on a cold load the
  // search field is not mounted yet, and an unfocused sheet would let
  // the dialog's focus trap pull focus to the first focusable element —
  // the × — and park its ring in the sheet (N2). The effect below then
  // moves focus on to the search field as soon as it mounts, which is
  // the standing behaviour (R-38: the sheet opens on the input,
  // keyboard up). A genuine Tab still rings the close button as it
  // should; only the manufactured on-open state is gone.
  useEffect(() => {
    if (!open) return
    let stopped = false
    let tries = 0
    const tick = () => {
      if (stopped) return
      const input = document.getElementById('ask-search')
      if (input instanceof HTMLInputElement) {
        input.focus()
        return
      }
      if (tries++ < 40) window.setTimeout(tick, 50)
    }
    tick()
    return () => { stopped = true }
  }, [open])

  // Pop-out entrance (Option 3, owner pick 2026-12-01): the panel springs
  // from the Ask button with a sparkle burst. The engine lives in
  // ask-pop.ts; this only wires it to the open state, polling briefly for
  // the sheet to mount the way the focus effect above does, and tears it
  // down on close so the sheet's own exit animation runs clean.
  useEffect(() => {
    if (!open) return
    let stopped = false
    let tries = 0
    let teardown: (() => void) | undefined
    const tick = () => {
      if (stopped) return
      const sheet = document.getElementById('vp-ask-sheet')
      if (sheet instanceof HTMLElement) {
        teardown = runAskPop(sheet)
        return
      }
      if (tries++ < 40) window.setTimeout(tick, 50)
    }
    tick()
    return () => {
      stopped = true
      teardown?.()
    }
  }, [open])

  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      id="vp-ask-sheet"
      title="Ask"
      className="vp-ask-sheet z-[80]"
      onCloseAutoFocus={(event) => {
        if (!returnFocus) return
        event.preventDefault()
        returnFocus()
      }}
      focusTitleOnOpen
      // No visible preamble (R-38): the sheet opens on the input, keyboard
      // up. The explanation stays as the sheet's accessible description.
      descriptionClassName="sr-only"
      description="Search in your own words, or ask for a plan like “plan my Saturday”. I’ll line up the stops here. Nothing is saved until you add it to your Itinerary."
    >
      {open && (
        <AiSearchBar
          city={city}
          today={today}
          inputId="ask-search"
          queryRequest={queryRequest}
          sharedSearch
          sheetMode
          onShowAll={() => onOpenChange(false)}
          onResult={() => onOpenChange(false)}
          surface="theme"
        />
      )}
    </BottomSheet>
  )
}
