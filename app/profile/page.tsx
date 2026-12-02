import { redirect } from 'next/navigation'

/**
 * A guessed account route (R-50): the account lives at /account, and the
 * URLs people reasonably type for it land there instead of the 404.
 */
export default function AccountAliasPage() {
  redirect('/account')
}
