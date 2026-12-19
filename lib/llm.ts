import 'server-only'
import { createGateway } from '@ai-sdk/gateway'
import { getVercelOidcToken } from '@vercel/oidc'
import { generateText, Output, type ModelMessage } from 'ai'

/**
 * Default model is the live AI Gateway id for the mini model these calls
 * already used. It accepts text, JSON, and PDF. Override with AI_GATEWAY_MODEL.
 */
const DEFAULT_MODEL = 'openai/gpt-5.4-mini'

export function gatewayModel(): string {
  const configured = process.env.AI_GATEWAY_MODEL?.trim()
  return configured || DEFAULT_MODEL
}

/** True when this process can authenticate to AI Gateway (OIDC on Vercel, API key locally). */
export function llmConfigured(): boolean {
  return Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN)
}

/**
 * The current request's Vercel OIDC token, or null when none is available.
 * At runtime Vercel delivers the token as the `x-vercel-oidc-token` request
 * header — it is NOT populated as an environment variable — so it has to be
 * resolved through @vercel/oidc from inside the request. Resolved fresh on
 * every call (tokens rotate), never logged, never stored. Any failure (no
 * request context, local dev without a pulled token) reads as "no token"
 * rather than throwing.
 */
async function vercelOidcToken(): Promise<string | null> {
  try {
    const token = await getVercelOidcToken()
    return token || null
  } catch {
    return null
  }
}

/**
 * Async companion to llmConfigured() that also sees the runtime OIDC token.
 * The sync check only sees environment variables, which a deployed function
 * never has for OIDC; request-scoped callers (the digest copy path) use this
 * so a deployed function counts as configured.
 */
export async function llmConfiguredAsync(): Promise<boolean> {
  if (llmConfigured()) return true
  return (await vercelOidcToken()) !== null
}

/**
 * Split system messages out of a chat message list. The AI SDK (ai@7)
 * rejects system entries inside `messages` in its client-side prompt
 * standardisation ("System messages are not allowed in the prompt or
 * messages fields. Use the instructions option instead"), so they travel
 * via generateText's `instructions` option instead, which the SDK turns
 * into the prompt's leading system entry for the provider. Lists with no
 * system messages — or no non-system message to send alongside one, or a
 * system message whose content is not plain text — are returned untouched.
 */
export function splitSystemMessages(messages: ModelMessage[]): { system?: string; rest: ModelMessage[] } {
  const systems = messages.filter((m) => m.role === 'system')
  if (systems.length === 0 || systems.length === messages.length || systems.some((m) => typeof m.content !== 'string')) {
    return { rest: messages }
  }
  return {
    system: systems.map((m) => m.content as string).join('\n\n'),
    rest: messages.filter((m) => m.role !== 'system'),
  }
}

/** One JSON object from AI Gateway. Throws if the gateway is unreachable or the body is not an object. */
export async function completeJson(opts: {
  messages: ModelMessage[]
  temperature?: number
  maxOutputTokens?: number
  timeoutMs: number
  maxRetries?: number
}): Promise<any> {
  // Auth is resolved per call. A stored API key keeps the exact behaviour it
  // has always had (bare model id; the SDK resolves credentials itself).
  // With no key, the request's OIDC token is handed to a gateway instance
  // created for this call, so a rotated token can never go stale in a
  // cached client; with no token either, the bare id keeps today's error
  // surface from the gateway itself.
  const oidc = process.env.AI_GATEWAY_API_KEY ? null : await vercelOidcToken()
  const { system, rest } = splitSystemMessages(opts.messages)
  const { output } = await generateText({
    model: oidc ? createGateway({ apiKey: oidc })(gatewayModel()) : gatewayModel(),
    ...(system ? { instructions: system } : {}),
    messages: rest,
    output: Output.json(),
    temperature: opts.temperature,
    maxOutputTokens: opts.maxOutputTokens,
    timeout: opts.timeoutMs,
    maxRetries: opts.maxRetries ?? 0,
    reasoning: 'none',
  })
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    throw new Error('LLM returned no JSON object')
  }
  return output
}
