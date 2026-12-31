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
  | { ok: false; tooLarge: boolean }

export async function readJsonBodyCapped(req: Request, maxBytes: number): Promise<CappedJsonBody> {
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, tooLarge: true }
  let text: string
  if (!req.body) {
    text = await req.text().catch(() => '')
    if (new TextEncoder().encode(text).length > maxBytes) return { ok: false, tooLarge: true }
  } else {
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          return { ok: false, tooLarge: true }
        }
        chunks.push(value)
      }
    } catch {
      return { ok: false, tooLarge: false }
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
    return { ok: false, tooLarge: false }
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
