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
  { href: '/promoters', label: 'Promoters' },
  { href: '/about#weekly-digest', label: 'Weekly digest' },
] as const

/**
 * The polished footer, v3 (staged 2026-12-09 for owner pick): one shared
 * component on a single left grid, in three quiet groups separated by
 * hairlines on a 24px rhythm — the acknowledgement (smallest, muted, set
 * on the measure), the six utility links on a single nowrap row with dot
 * separators (the "For promoters" label shortens to "Promoters"; the row's
 * type size is set by the footer block in app/globals.css — variant B
 * 11px / variant C 12px), and a bottom group carrying all seven socials
 * on the grid with the © line last. On desktop the bottom group becomes
 * one row: © left, socials right. Everything that used to live here
 * (columns, cities, the digest form, the full acknowledgement card, the
 * disclaimer and the legal list) lives on the About hub (/about) or in
 * the main navigation.
 */
export function SiteFooter() {
  const year = new Date().getFullYear()
  return (
    <footer className="vp-site-footer mt-10 border-t border-border">
      <div className="vp-wrap px-4 py-8 sm:px-6 sm:py-10">
        <p className="vp-footer-ack text-xs leading-relaxed text-muted-foreground">
          <Link href="/about#acknowledgement-of-country" className="hover:text-foreground hover:underline">
            {FOOTER_ACKNOWLEDGEMENT_LINE}
          </Link>
        </p>
        <nav aria-label="Footer" className="vp-footer-nav mt-6 border-t border-border pt-4">
          <div className="flex flex-nowrap items-center">
            {/* The separator trails its link (and the last link carries
                none), so the row reads as one dotted line at any width. */}
            {FOOTER_LINKS.map((link, index) => (
              <span key={link.href} className="flex shrink-0 items-center whitespace-nowrap">
                <Link href={link.href} className="vp-foot-link">{link.label}</Link>
                {index < FOOTER_LINKS.length - 1 && (
                  <span aria-hidden="true" className="vp-footer-sep text-muted-foreground">·</span>
                )}
              </span>
            ))}
          </div>
        </nav>
        <div className="mt-6 flex flex-col border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between">
          <ul
            className="-ml-[0.375rem] flex gap-1 sm:order-2 sm:-mr-[0.375rem] sm:ml-0"
            aria-label="VibePeep on social"
          >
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
          <p className="mt-4 text-xs text-muted-foreground sm:order-1 sm:mt-0">© {year} VibePeep</p>
        </div>
      </div>
    </footer>
  )
}
