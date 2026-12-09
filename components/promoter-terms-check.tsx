'use client'

import Link from 'next/link'
import { PROMOTER_TERMS_VERSION } from '@/lib/legal-docs'

export function PromoterTermsCheck({ id, checked, onChange }: { id: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <div className="flex items-start gap-2 text-sm">
      {/* Audit v4 N5: the hit area is the box LABEL itself — 44×44px,
          offset by -14px margins so its layout footprint is unchanged;
          the words are a second label for the same input. */}
      <label htmlFor={id} className="-m-3.5 grid h-11 w-11 shrink-0 cursor-pointer place-items-center">
        <input id={id} name={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label="I agree to the Promoter Terms" />
      </label>
      <label htmlFor={id} className="cursor-pointer">
        I agree to the <Link href="/terms/promoters" className="vp-hit-link underline underline-offset-2" target="_blank">Promoter Terms</Link> (version {PROMOTER_TERMS_VERSION}).
      </label>
    </div>
  )
}
