import Link from 'next/link'

// APP 5 collection notice for the signup form (footer slim-down,
// 2026-12-04). Grounded in app/api/signup/route.ts: the route stores the
// account in the database (name, email, a hashed password, the year of
// birth, role, home city and — for event-goers only — the digest box's
// state as emailOptIn), and sends the verification email through the
// site's email service (lib/email via lib/account-flow). The Google
// door creates the account from the name and email Google shares, and
// asks for the year on the next screen, before the account activates.
// The year is named here because the form collects it (Children's Code
// P0, P0-PLAN §1.1 — the P0 notice must at least be complete; the full
// cl. 26 notice is a P1 item). Rendered on the shared
// SignupForm, so both roles and the Google door carry it. The digest
// sentence renders only on the consumer form: the digest box exists
// only for that role, and the API never digest-enrols promoters.
const SIGNUP_NOTICE_BEFORE_DIGEST =
  'VibePeep collects your name, email, password and the year you were born to run your account — your saves, reminders and, for promoters, your listings. We ask for the year because VibePeep is for people aged 15 and over, and to give under-18s extra privacy protections.'
const SIGNUP_DIGEST_SENTENCE =
  'If the weekly digest box is ticked, we also use your email to send the digest.'
const SIGNUP_NOTICE_AFTER_DIGEST =
  'Our email service sends account emails such as verification. If you sign up with Google, Google shares your name and email with us so we can create your account. You can ask us to access or correct your details, or make a complaint, as set out in our'

export const SIGNUP_COLLECTION_NOTICE =
  `${SIGNUP_NOTICE_BEFORE_DIGEST} ${SIGNUP_DIGEST_SENTENCE} ${SIGNUP_NOTICE_AFTER_DIGEST}`

export function SignupCollectionNotice({ showDigestSentence = false }: { showDigestSentence?: boolean }) {
  const notice = showDigestSentence
    ? SIGNUP_COLLECTION_NOTICE
    : `${SIGNUP_NOTICE_BEFORE_DIGEST} ${SIGNUP_NOTICE_AFTER_DIGEST}`
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {notice} <Link href="/privacy" className="vp-hit-link underline hover:text-foreground">Privacy Policy</Link>.
    </p>
  )
}
