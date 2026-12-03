import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// N2 (P5): the Ask sheet's first focus must land inside the sheet on
// its heading — never on the close button, whose focus ring was the
// visible symptom — while the standing behaviour (R-38: the sheet
// opens on the search input, keyboard up) still takes over once the
// field mounts, and a genuine Tab keeps its ring on the close button.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('BottomSheet can land first focus on the sheet title', () => {
  const sheet = read('../components/ui/bottom-sheet.tsx')
  assert.ok(sheet.includes('focusTitleOnOpen'), 'BottomSheet must offer the heading-focus opt-in')
  assert.ok(sheet.includes('titleRef.current?.focus()'), 'open auto-focus must target the title')
  assert.ok(sheet.includes('tabIndex: -1'), 'the title must be programmatically focusable, not a tab stop')
  assert.ok(sheet.includes('event.preventDefault()'), 'the Radix default focus choice must always be prevented')
})

test('AskSheet opts in and keeps its input focus behaviour', () => {
  const ask = read('../components/ask-sheet.tsx')
  assert.ok(ask.includes('focusTitleOnOpen'), 'AskSheet must opt into heading focus')
  assert.ok(ask.includes("document.getElementById('ask-search')"), 'the search field still takes focus once mounted (R-38)')
})

test('the close button keeps its focus-visible ring for genuine keyboard use', () => {
  const sheet = read('../components/ui/sheet.tsx')
  assert.ok(sheet.includes('focus-visible:ring-2'), 'the close button ring must survive — only the manufactured on-open state is removed')
})

test('sheets that do not opt in are untouched: Menu and the peek keep the plain default', () => {
  const sheet = read('../components/ui/bottom-sheet.tsx')
  assert.ok(sheet.includes('if (focusTitleOnOpen) titleRef.current?.focus()'), 'heading focus must fire only for opted-in sheets')
})
