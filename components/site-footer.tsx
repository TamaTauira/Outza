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
 * The polished footer (redesign staged 2026-12-09): one shared component on
 * a single left grid, in three quiet groups separated by hairlines on a
 * 24px rhythm — the acknowledgement (smallest, muted, set on the measure),
 * the six utility links (a two-column grid on phones, one spaced row from
 * sm up; no dot separators, so no line can orphan or dangle), and a bottom
 * group carrying all seven socials on the grid with the © line last. On
 * desktop the bottom group becomes one row: © left, socials right.
 * Everything that used to live here (columns, cities, the digest form, the
 * full acknowledgement card, the disclaimer and the legal list) lives on
 * the About hub (/about) or in the main navigation.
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
        <nav aria-label="Footer" className="mt-6 border-t border-border pt-4">
          <ul className="grid grid-cols-2 gap-x-6 sm:flex sm:flex-wrap sm:gap-x-10">
            {FOOTER_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="vp-foot-link w-full sm:w-auto">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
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
