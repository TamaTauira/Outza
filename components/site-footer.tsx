import Link from 'next/link'
import { SocialIcon } from '@/components/site-social-icons'
import { FOOTER_SOCIAL } from '@/lib/site-social'

/** The one-line acknowledgement carried on every page (footer slim-down, 2026-12-04). It links to the full Acknowledgement of Country on the About hub. */
export const FOOTER_ACKNOWLEDGEMENT_LINE =
  'VibePeep acknowledges the Traditional Owners of Country throughout Australia and pays respect to Elders past and present.'

const FOOTER_LINKS = [
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
  { href: '/contact', label: 'Contact' },
  { href: '/about', label: 'About' },
  { href: '/promoters', label: 'For promoters' },
  { href: '/about#weekly-digest', label: 'Weekly digest' },
] as const

/**
 * The slim footer (owner-approved 2026-12-04): one acknowledgement line and
 * one row — © line, the utility links and all seven social channels (the
 * owner's approval amendment: every social link is shown).
 * Everything that used to live here (columns, cities, the digest form, the
 * full acknowledgement card, the disclaimer and the legal list) now lives
 * on the About hub (/about) or in the main navigation.
 */
export function SiteFooter() {
  const year = new Date().getFullYear()
  return (
    <footer className="vp-site-footer mt-10 border-t border-border">
      <div className="vp-wrap px-4 py-6 sm:px-6">
        <p className="text-xs leading-relaxed text-muted-foreground">
          <Link href="/about#acknowledgement-of-country" className="hover:text-foreground hover:underline">
            {FOOTER_ACKNOWLEDGEMENT_LINE}
          </Link>
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm text-muted-foreground">© {year} VibePeep</p>
          <nav aria-label="Footer" className="flex flex-wrap items-center">
            {/* The separator trails its link (and the last link carries
                none), so a wrapped line never starts with a stray "·". */}
            {FOOTER_LINKS.map((link, index) => (
              <span key={link.href} className="flex items-center">
                <Link href={link.href} className="vp-foot-link">{link.label}</Link>
                {index < FOOTER_LINKS.length - 1 && (
                  <span aria-hidden="true" className="mx-1 text-muted-foreground">·</span>
                )}
              </span>
            ))}
          </nav>
          <ul className="ml-auto flex flex-wrap gap-[0.125rem]" aria-label="VibePeep on social">
            {FOOTER_SOCIAL.map((item) => (
              <li key={item.id}>
                <a
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`VibePeep on ${item.label}`}
                  className="vp-social"
                >
                  <SocialIcon id={item.id} />
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </footer>
  )
}
