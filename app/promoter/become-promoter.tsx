'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useSession, getCsrfToken } from 'next-auth/react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { safeNextPath } from '@/lib/safe-next'
import { PromoterTermsCheck } from '@/components/promoter-terms-check'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function BecomePromoter() {
  const router = useRouter()
  const { update } = useSession() || {}
  const [orgName, setOrgName] = useState('')
  const [agreePromoterTerms, setAgreePromoterTerms] = useState(false)
  const [loading, setLoading] = useState(false)
  const ready = agreePromoterTerms && orgName.trim().length > 0

  async function switchRole() {
    if (!agreePromoterTerms) { toast.error('Tick that you agree to the Promoter Terms.'); return }
    if (!orgName.trim()) { toast.error('Enter an organisation name.'); return }
    setLoading(true)
    try {
      const r = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'PROMOTER', orgName: orgName.trim(), agreePromoterTerms: true }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof data?.error === 'string' ? data.error : `Request failed (${r.status})`)
      // Refresh the session cookie with an explicit session-update POST.
      // Diagnosis on the deployed build (P1-001 fix round, network
      // capture): useSession().update() — bare AND with data — never
      // issued this POST in the pinned next-auth beta (no /api/auth/csrf
      // fetch, no POST, only a GET refetch), so the jwt 'update' trigger
      // never fired and the role stayed stale until the 60s gate lapsed.
      // A manual POST to /api/auth/session with a CSRF token was verified
      // live to return the refreshed session and re-issue the cookie.
      // The empty data object carries no role claim: the jwt callback
      // ignores client-passed session data and re-reads the role from
      // the database on the update trigger, and this runs only after
      // the PATCH above has already persisted role='PROMOTER'.
      const csrfToken = await getCsrfToken().catch(() => null)
      if (csrfToken) {
        await fetch('/api/auth/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ csrfToken, data: {} }),
        }).catch(() => {})
      }
      await update?.()
      toast.success('You’re a promoter now')
      // Keep the query the visitor arrived with (tab/package/duration from a
      // pricing or promoters CTA) so the dashboard opens on their pick. The
      // pathname is fixed here, and safeNextPath rejects anything that is not
      // a plain same-site path, falling back to the bare dashboard.
      router.replace(safeNextPath(`/promoter${window.location.search}`, '/promoter'))
      router.refresh()
    } catch (e) {
      console.error(e)
      toast.error(e instanceof Error ? e.message : 'Couldn’t switch you over. Give it another go.')
      setLoading(false)
    }
  }

  return (
    <div className="mx-auto max-w-sm space-y-3 text-left lg:mx-0">
      <div className="space-y-1.5">
        <Label htmlFor="become-org-name">Organisation name</Label>
        <Input id="become-org-name" name="orgName" value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="Organisation name" className="h-11" />
      </div>
      <PromoterTermsCheck id="become-promoter-terms" checked={agreePromoterTerms} onChange={setAgreePromoterTerms} />
      <Button onClick={switchRole} disabled={loading || !ready} className="h-10 px-5 font-semibold">
        {loading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Switch to Promoter
      </Button>
    </div>
  )
}
