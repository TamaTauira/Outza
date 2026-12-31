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
