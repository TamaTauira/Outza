import bcrypt from 'bcryptjs'

/**
 * Timing parity for the credential doors (F-15 partial).
 *
 * Every password door (auth.ts authorize, POST /api/auth/login,
 * lib/app-auth loginWithPassword) used to skip the bcrypt compare when
 * the address was unknown or the account had no password (a
 * Google-created account), so those refusals returned measurably
 * faster than a wrong-password refusal — an account-enumeration
 * timing oracle despite the identical error copy. The doors now run
 * exactly one compare per attempt: against the stored hash when there
 * is one, otherwise against this dummy.
 *
 * The dummy is a valid bcrypt hash (cost 10, matching the signup hash
 * cost in app/api/signup) of a random string generated when this
 * module was authored and then discarded. It is not, and never was,
 * anyone's password; a compare against it cannot succeed for a real
 * credential, and comparePasswordOrDummy returns false on the dummy
 * path regardless of the compare outcome.
 */
export const DUMMY_PASSWORD_HASH = '$2b$10$1mSUoR6.naXiakdUAMDGwOzxdZ1CDnFgYTHuSPnZmCdKUOnoSAJUe'

/**
 * One bcrypt compare, always. True only when a stored hash exists AND
 * the password matches it. The login throttle is judged by the caller
 * before this runs, exactly as before: a throttled attempt still never
 * reaches a compare.
 */
export async function comparePasswordOrDummy(
  password: string,
  storedHash: string | null | undefined,
): Promise<boolean> {
  const ok = await bcrypt.compare(password, storedHash || DUMMY_PASSWORD_HASH)
  return !!storedHash && ok
}
