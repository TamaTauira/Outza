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
 * Bounded salvage of one top-level string field from a body prefix
 * that never parsed whole (oversized logout). This is a structural
 * scan of the top-level object only — never a regex over the raw
 * text: a `"refreshToken"` spelled inside a nested object, an array,
 * or another string's value is not the presented token, and a regex
 * that matched it would report a successful logout while the real
 * top-level token stayed live. Duplicate top-level spellings refuse
 * too (JSON.parse would take the last; a prefix cannot prove which
 * one the whole body meant). The value must be complete inside the
 * prefix and token-shaped. Callers must still treat the result as
 * untrusted and verify the revocation actually landed — logout
 * answers ok only when a row was deleted.
 */
export function salvageJsonStringField(prefix: string, field: string, maxLength: number): string | null {
  let i = 0
  const n = prefix.length
  const ws = () => { while (i < n && (prefix[i] === ' ' || prefix[i] === '\t' || prefix[i] === '\n' || prefix[i] === '\r')) i++ }
  // Parse a JSON string at i; returns its decoded value, or null if
  // malformed or cut off by the prefix bound.
  const parseString = (): string | null => {
    if (prefix[i] !== '"') return null
    let j = i + 1
    while (j < n) {
      const c = prefix[j]
      if (c === '\\') { j += 2; continue }
      if (c === '"') {
        try {
          const value = JSON.parse(prefix.slice(i, j + 1)) as unknown
          i = j + 1
          return typeof value === 'string' ? value : null
        } catch { return null }
      }
      if (c < ' ') return null
      j++
    }
    return null
  }
  // Skip one JSON value at i structurally. False when malformed or
  // truncated by the bound — the scan then proves nothing.
  const skipValue = (depth: number): boolean => {
    if (depth > 64) return false
    ws()
    const c = prefix[i]
    if (c === '"') return parseString() !== null
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']'
      i++; ws()
      if (prefix[i] === close) { i++; return true }
      for (;;) {
        if (c === '{') {
          ws()
          if (parseString() === null) return false
          ws()
          if (prefix[i] !== ':') return false
          i++
        }
        if (!skipValue(depth + 1)) return false
        ws()
        if (prefix[i] === ',') { i++; continue }
        if (prefix[i] === close) { i++; return true }
        return false
      }
    }
    const literal = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(prefix.slice(i))
    if (!literal) return false
    i += literal[0].length
    return true
  }
  ws()
  if (prefix[i] !== '{') return null
  i++; ws()
  if (prefix[i] === '}') return null
  let found: string | null = null
  for (;;) {
    ws()
    const key = parseString()
    if (key === null) return null
    ws()
    if (prefix[i] !== ':') return null
    i++; ws()
    if (key === field) {
      if (found !== null) return null // duplicate top-level spelling: ambiguous, refuse
      const value = parseString()
      if (value === null) return null
      if (value.length < 8 || value.length > maxLength || !/^[A-Za-z0-9_\-+/=]+$/.test(value)) return null
      found = value
    } else if (!skipValue(0)) {
      // A value the scan cannot step over cleanly (malformed or cut
      // off) means a later top-level field cannot be proven either.
      // But a token already found before the truncation is still the
      // one top-level spelling seen; the caller's deleted-row check
      // is what makes answering ok honest.
      return found
    }
    ws()
    if (prefix[i] === ',') { i++; continue }
    // End of the object, or the prefix ran out after a complete
    // field: either way `found` is the only top-level spelling the
    // bound contains. Anything else is malformed — refuse.
    if (prefix[i] === '}' || i >= n) return found
    return null
  }
}

/**
 * Character-capped JSON reading for the two doors whose limit is a
 * character count, not a byte count (collections, itinerary: the
 * stored snapshot's size rule predates the streaming reader and is
 * spelled in JS string length). The char semantics are preserved
 * exactly, without ever buffering or parsing an oversized graph:
 *
 * - a declared content-length beyond 3x the char max is refused
 *   sight-unseen — no JSON text carries more than 3 UTF-8 bytes per
 *   UTF-16 code unit, so such a body is provably over the char max;
 * - otherwise the body streams through a decoder that counts
 *   characters as they arrive and aborts the moment the count
 *   passes the max, before any parse; retained text never exceeds
 *   the max, and the byte total is separately bounded at 3x as a
 *   transport bound;
 * - only a body known to fit the char max is parsed.
 */
export async function readJsonBodyCharCapped(req: Request, maxChars: number): Promise<CappedJsonBody> {
  const tooLarge: CappedJsonBody = { ok: false, tooLarge: true, empty: false, prefix: '' }
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxChars * 3) return tooLarge
  if (!req.body) {
    const text = await req.text().catch(() => '')
    if (text.length > maxChars) return tooLarge
    try {
      return { ok: true, value: JSON.parse(text) }
    } catch {
      return { ok: false, tooLarge: false, empty: text.trim() === '', prefix: '' }
    }
  }
  const reader = req.body.getReader()
  const decoder = new TextDecoder()
  const parts: string[] = []
  let chars = 0
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxChars * 3) {
        await reader.cancel().catch(() => {})
        return tooLarge
      }
      // Decode in bounded slices so one huge chunk cannot expand
      // into an unbounded string before the char count judges it.
      for (let offset = 0; offset < value.byteLength; offset += 64 * 1024) {
        const piece = decoder.decode(value.subarray(offset, offset + 64 * 1024), { stream: true })
        chars += piece.length
        if (chars > maxChars) {
          await reader.cancel().catch(() => {})
          return tooLarge
        }
        parts.push(piece)
      }
    }
  } catch {
    return { ok: false, tooLarge: false, empty: false, prefix: '' }
  }
  const tail = decoder.decode()
  chars += tail.length
  if (chars > maxChars) return tooLarge
  parts.push(tail)
  const text = parts.join('')
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, tooLarge: false, empty: text.trim() === '', prefix: '' }
  }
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
