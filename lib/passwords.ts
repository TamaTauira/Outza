/** Shared password rules for signup, reset, and account changes. */

const COMMON = new Set([
  'password', 'password1', 'password123', 'passw0rd', '12345678', '123456789', '1234567890',
  'qwerty', 'qwerty123', 'qwertyui', 'letmein', 'welcome', 'welcome1', 'iloveyou', 'admin',
  'admin123', 'abc123', '11111111', '00000000', 'sunshine', 'princess', 'football', 'baseball',
  'dragon', 'master', 'monkey', 'shadow', 'ashley', 'bailey', 'trustno1', 'superman', 'michael',
  'login', 'starwars', 'hello123', 'freedom', 'whatever', 'qazwsx', 'vibepeep', 'changeme',
])

export const PASSWORD_RULES = 'At least 8 characters, with a letter and a number. Not a common password.'

export const PASSWORD_MAX_BYTES = 72

export function passwordError(password: string): string | null {
  if (password.length < 8) return 'Use at least 8 characters.'
  // bcrypt implementations treat the password as a C string: a NUL
  // byte can silently end the credential there, so everything after
  // it would be decoration. New passwords may not carry one.
  if (password.includes('\0')) return 'That password contains a character that cannot be used.'
  // bcrypt only ever reads the first 72 BYTES of a password: anything
  // beyond is silently ignored, so two different long passwords
  // sharing a 72-byte prefix would be the same credential. New
  // passwords (signup, reset, change — every caller of this rule) are
  // capped at 72 bytes of UTF-8, multibyte characters counting for
  // what they encode to. Existing hashes are untouched: sign-in still
  // compares whatever was stored, truncation and all, until the
  // person next sets a password under this rule.
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return 'That password is too long.'
  if (password.length > 200) return 'That password is too long.'
  if (COMMON.has(password.toLowerCase())) return 'That password is too common. Pick something less obvious.'
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use at least one letter and one number.'
  return null
}
