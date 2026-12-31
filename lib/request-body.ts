/**
 * Bounded JSON body reading for the account doors. req.json() buffers
 * the whole body before any schema cap can judge it, so an oversized
 * payload is paid for in memory before it is refused. This reader
 * refuses on the declared content-length first, then streams and
 * stops the moment the running total passes the cap — the parse only
 * ever runs on a body already known to fit.
 */

export type CappedJsonBody =
  | { ok: true; value: unknown }
  | {
      ok: false
      tooLarge: boolean
      /** No body at all (or only whitespace): doors whose empty-body
       *  behaviour is a deliberate default may keep it, while a
       *  malformed or oversized body is refused honestly. */
      empty: boolean
      /** The first `maxBytes` of the body as text, for the one
       *  bounded salvage (app logout's refresh token): a token that
       *  is parseable inside the bound can still be revoked even
       *  when junk padding pushed the whole body past the cap. */
      prefix: string
    }

export async function readJsonBodyCapped(req: Request, maxBytes: number): Promise<CappedJsonBody> {
  // A declared oversize is NOT refused sight-unseen any more: the
  // stream is read up to the cap (bounded either way) so the prefix
  // is available for salvage, then cancelled. The parse still only
  // ever runs on a body already known to fit.
  let text: string
  if (!req.body) {
    text = await req.text().catch(() => '')
    const bytes = new TextEncoder().encode(text)
    if (bytes.length > maxBytes) {
      return { ok: false, tooLarge: true, empty: false, prefix: new TextDecoder().decode(bytes.slice(0, maxBytes)) }
    }
  } else {
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (total + value.byteLength > maxBytes) {
          const keep = value.slice(0, maxBytes - total)
          if (keep.byteLength) chunks.push(keep)
          await reader.cancel().catch(() => {})
          const bytes = new Uint8Array(maxBytes)
          let offset = 0
          for (const chunk of chunks) {
            bytes.set(chunk, offset)
            offset += chunk.byteLength
          }
          return { ok: false, tooLarge: true, empty: false, prefix: new TextDecoder().decode(bytes) }
        }
        total += value.byteLength
        chunks.push(value)
      }
    } catch {
      return { ok: false, tooLarge: false, empty: false, prefix: '' }
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    text = new TextDecoder().decode(bytes)
  }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, tooLarge: false, empty: text.trim() === '', prefix: text }
  }
}

/**
 * Bounded salvage of one string field from a body prefix that never
 * parsed whole (oversized logout): finds `"field": "value"` inside
 * the already-bounded prefix and returns the value only when it is
 * a plausible token shape. Callers must treat the result as
 * untrusted — logout hashes it and deletes only the caller's own
 * matching row, so a forged extraction can burn nothing but a token
 * the caller already holds.
 */
export function salvageJsonStringField(prefix: string, field: string, maxLength: number): string | null {
  const match = new RegExp(`"${field}"\\s*:\\s*"([A-Za-z0-9_\\-+/=]{8,${maxLength}})"`).exec(prefix)
  return match ? match[1] : null
}

/** Register bodies are a handful of short fields; 16 KB is generous. */
export const REGISTER_BODY_MAX_BYTES = 16 * 1024
/** Forgot bodies are one email field (schema-capped at 1024 chars). */
export const FORGOT_BODY_MAX_BYTES = 8 * 1024
/** Password-change bodies are three short fields (1024 chars each). */
export const PASSWORD_CHANGE_BODY_MAX_BYTES = 16 * 1024
/** Apple bodies carry an identity token (schema-capped at 8192
 *  chars) plus a nonce and a name. */
export const APPLE_BODY_MAX_BYTES = 16 * 1024
/** Google bodies carry one ID token (capped at 8192 chars in the route). */
export const GOOGLE_BODY_MAX_BYTES = 16 * 1024
/** Login bodies are an email plus a password (1024 chars each at most
 *  in practice; the cap is generous headroom, not a field rule). */
export const LOGIN_BODY_MAX_BYTES = 16 * 1024
/** Reset bodies are a token (512 chars at the app door) plus a password. */
export const RESET_BODY_MAX_BYTES = 16 * 1024
/** Verify bodies are one token (512 chars at the app door) or {resend}. */
export const VERIFY_BODY_MAX_BYTES = 8 * 1024
/** Refresh/logout bodies are one refresh token. */
export const REFRESH_BODY_MAX_BYTES = 8 * 1024
export const LOGOUT_BODY_MAX_BYTES = 8 * 1024
/** Connect-Google intent bodies are one short returnTo enum value. */
export const GOOGLE_LINK_BODY_MAX_BYTES = 4 * 1024
/** Account-close bodies are one confirm-email field. */
export const CLOSE_BODY_MAX_BYTES = 8 * 1024
/** Birth-year bodies are one year field. */
export const BIRTH_YEAR_BODY_MAX_BYTES = 4 * 1024
/** Profile bodies are the handful of short profile/preference
 *  fields (bio is the longest at 1000 chars); 32 KB is generous. */
export const PROFILE_BODY_MAX_BYTES = 32 * 1024
/** Legal-accept bodies are one short context enum value. */
export const LEGAL_ACCEPT_BODY_MAX_BYTES = 4 * 1024
/** Saved/follow toggle bodies are one id/kind/value triple. */
export const SAVED_BODY_MAX_BYTES = 8 * 1024
export const FOLLOWS_BODY_MAX_BYTES = 8 * 1024
/** Reaction bodies are one kind plus a boolean. */
export const REACTION_BODY_MAX_BYTES = 4 * 1024
