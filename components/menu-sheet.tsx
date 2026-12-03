'use client'

import type { ComponentType, ReactNode } from 'react'
import Link from 'next/link'
import { Building2, List, LogOut, Megaphone, Settings, ShieldCheck, User, UserPlus } from 'lucide-react'
import { signOutAndRedirect } from '@/lib/sign-out'
import { TrustCount } from '@/components/admin-nav'
import { useHasLocalListings } from '@/components/use-has-local-listings'
import { BottomSheet } from '@/components/ui/bottom-sheet'

type Item = {
  href?: string
  label: string
  Icon: ComponentType<{ className?: string }>
  onClick?: () => void
  extra?: ReactNode
}

/** Same destinations as the header account menu, in a thumb-height sheet. */
export function MenuSheet({
  open,
  onOpenChange,
  signedIn,
  name,
  isPromoter,
  isAdmin,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  signedIn: boolean
  name: string
  isPromoter: boolean
  isAdmin: boolean
}) {
  const close = () => onOpenChange(false)
  const venue = process.env.NEXT_PUBLIC_OWNERSHIP_UI !== '0'
  const hasListings = useHasLocalListings(signedIn)
  const items: Item[] = signedIn
    ? [
        { href: isPromoter ? '/promoter/settings' : '/account', label: isPromoter ? 'Promoter settings' : 'Your account', Icon: Settings },
        ...(hasListings ? [{ href: '/local?tab=mine', label: 'Your listings', Icon: List }] : []),
        ...(isPromoter ? [{ href: '/promoter', label: 'Promoter dashboard', Icon: Megaphone }] : []),
        ...(isPromoter && venue ? [{ href: '/venue', label: 'My venue', Icon: Building2 }] : []),
        ...(isAdmin ? [{ href: '/admin/trust', label: 'Trust & listings', Icon: ShieldCheck, extra: <TrustCount className="ml-auto" /> }] : []),
        { label: 'Sign out', Icon: LogOut, onClick: () => { close(); void signOutAndRedirect('/') } },
      ]
    : [
        { href: '/signup', label: 'Join free', Icon: UserPlus },
        { href: '/login', label: 'Sign in', Icon: User },
        { href: '/promoters', label: 'For promoters', Icon: Megaphone },
      ]

  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      id="vp-menu-sheet"
      title={signedIn ? name : 'Menu'}
      description="Account and site links"
      descriptionClassName="sr-only"
      className="vp-ask-sheet vp-menu-sheet"
    >
        {!signedIn && (
          <div className="px-2 pb-1">
            <p className="text-base font-semibold">Join VibePeep — it&rsquo;s free</p>
            <p className="mt-1 text-sm text-muted-foreground">Save events, get a reminder the day before, and keep your saves on every device.</p>
          </div>
        )}
        <ul className="mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1">
          {items.map((item) => {
            const { Icon } = item
            const className = 'flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left text-base font-medium hover:bg-muted'
            const inner = (
              <>
                <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 flex-1">{item.label}</span>
                {item.extra}
              </>
            )
            return (
              <li key={item.label}>
                {item.href ? (
                  <Link href={item.href} className={className} onClick={close}>{inner}</Link>
                ) : (
                  <button type="button" className={className} onClick={item.onClick}>{inner}</button>
                )}
              </li>
            )
          })}
        </ul>
    </BottomSheet>
  )
}
