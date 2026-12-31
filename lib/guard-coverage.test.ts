import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

// Guard-coverage inventory (Phase 1 security report §3 F-04, Phase 2 A-6).
//
// proxy.ts does no authentication: every one of the repo's route handlers
// guards itself, hand-rolled per route. Before this test there was no safety
// net — one future route that forgot its check would have been fully public
// with nothing behind it. This test is that net: every route handler in the
// repo must land in exactly one of two classifications —
//
//   1. GUARD-CALLED: the handler's own source (or the one lib handler it
//      delegates to) CALLS a recognised guard. A guard pattern only matches
//      a call site in real code: comments and import statements are stripped
//      before matching, and the CONTENTS of string and template literals
//      are blanked before matching (code inside a template `${...}`
//      expression is real code and is still scanned), and every pattern is
//      anchored to a call (`name(`), so merely mentioning or importing a
//      guard never counts — and neither does naming one inside a string
//      or template literal.
//      What this classification proves, and what it does not: it proves a
//      guard is CALLED in the file (or delegated to as pinned below). It
//      does NOT prove every exported method branches on the guard's
//      result — per-method enforcement is reviewer territory, not
//      something this census claims.
//   2. PUBLIC_WITH_REASONS: the handler is intentionally public and sits on
//      the explicit list below, where each entry carries the reason a
//      reviewer can check — including, honestly, the abuse controls it does
//      NOT have. A route whose session use is OPTIONAL (personalisation or
//      attribution only; the handler fully works signed-out) is NOT guarded
//      and belongs here, never in classification 1.
//
// Adding a route? Either guard it with one of the patterns below, or add a
// PUBLIC_WITH_REASONS entry with a checkable reason. Adding a new KIND of
// guard? Add its pattern here in the same PR, named for the real helper.
//
// Regex literals: the stripper IS regex-aware (a `/` that can start a
// regex — judged from the previous significant token — opens a regex
// state whose contents are blanked, character classes and escapes
// honoured), because real routes contain regexes holding quote
// characters (e.g. the CSV-cell quoting regex in the promoter export
// routes) that would otherwise desync string tracking and blank the
// genuine guard call that follows. Residual bound, honestly stated:
// the regex/division decision is the standard previous-token
// heuristic, not a full parse, and it can misjudge in BOTH
// directions:
//
//   - Division misjudged as a regex: a `/` the heuristic takes for a
//     regex opener (after an operator or a recognised keyword) when
//     the code meant division swallows the following code as
//     "regex contents" and blanks it, so a genuinely guarded route
//     can look unguarded. This direction is fail-CLOSED — this test
//     fails and a human looks.
//
//   - Regex misjudged as division: a regex literal in
//     expression-statement position — after `)`, `]`, `}`, or a
//     keyword outside the recognised set (the set lives in
//     stripCommentsAndImports below) — is treated as division, so
//     its contents are NOT blanked and stay scannable. Guard-shaped
//     text inside such a regex could therefore in principle
//     classify an unguarded route as guarded. This direction is
//     NOT fail-closed, and this header does not claim otherwise.
//     No route in the current tree uses those positions in a way
//     that affects its classification (verified against the tree
//     at census time, when this bound was rewritten), and the
//     self-check fixtures at the end of this file pin the
//     scanner's actual behaviour in those positions so the
//     residual stays visible: if a scanner improvement changes
//     them, the fixtures fail and must be updated deliberately.

type Guard = { name: string; pattern: RegExp }

const GUARDS: Guard[] = [
  // Session / role guards (lib/session.ts, auth.ts, lib/partner-auth.ts).
  { name: 'session user (getSessionUser)', pattern: /(?<![\w.])getSessionUser\s*\(/ },
  { name: 'Auth.js session (auth())', pattern: /(?<![\w.])auth\s*\(/ },
  { name: 'admin role (requireAdmin)', pattern: /(?<![\w.])requireAdmin\s*\(/ },
  { name: 'partner session (requirePartner)', pattern: /(?<![\w.])requirePartner\s*\(/ },
  // Cron secret (lib/cron-auth.ts, or the inline CRON_SECRET comparison a
  // few cron routes still roll themselves). CRON_SECRET is a value compared
  // against the request, not a callable, so it stays a bare identifier — but
  // it is matched only in stripped code, never in a comment, an import,
  // or a string/template literal (their contents are blanked).
  { name: 'cron secret (cronAuthorized)', pattern: /(?<![\w.])cronAuthorized\s*\(/ },
  { name: 'cron secret (inline CRON_SECRET check)', pattern: /\bCRON_SECRET\b/ },
  // Webhook signatures.
  // constructEvent is a method on the Stripe client (stripe.webhooks.constructEvent).
  { name: 'Stripe webhook signature (constructEvent)', pattern: /(?<![\w])constructEvent\s*\(/ },
  { name: 'Resend webhook signature (verifyResendWebhook)', pattern: /(?<![\w.])verifyResendWebhook\s*\(/ },
  // Captcha gate (lib/turnstile.ts) — the gate on the public contact form.
  { name: 'Turnstile (verifyTurnstile)', pattern: /(?<![\w.])verifyTurnstile\s*\(/ },
  // Signed / hashed bearer tokens and emailed codes.
  { name: 'signed email link (verify / verifyUnsubscribe from lib/newsletter/links)', pattern: /(?<![\w.])(?:verify|verifyUnsubscribe)\s*\(/ },
  { name: 'digest confirm token (verifyDigestConfirm)', pattern: /(?<![\w.])verifyDigestConfirm\s*\(/ },
  { name: 'ops digest token (consumeDigestLink)', pattern: /(?<![\w.])consumeDigestLink\s*\(/ },
  { name: 'ops read token (opsReadAuthorized)', pattern: /(?<![\w.])opsReadAuthorized\s*\(/ },
  { name: 'owner idea token (readIdea)', pattern: /(?<![\w.])readIdea\s*\(/ },
  { name: 'community verification code/token (verifyCommunity)', pattern: /(?<![\w.])verifyCommunity\s*\(/ },
  { name: 'community manage token (delegated to lib/community)', pattern: /(?<![\w.])(?:updateManagedListing|loadManagedListing)\s*\(/ },
  { name: 'venue ownership code (verifyVenueCode)', pattern: /(?<![\w.])verifyVenueCode\s*\(/ },
  { name: 'account token (verifyEmail / resetPassword)', pattern: /(?<![\w.])(?:verifyEmail|resetPassword)\s*\(/ },
  // Native-app bearer tokens (lib/app-auth): authenticateAppRequest
  // verifies the HS256 access token and compares its sessionVersion
  // claim with the live user row on every call.
  { name: 'app bearer token (authenticateAppRequest)', pattern: /(?<![\w.])authenticateAppRequest\s*\(/ },
  { name: 'Together plan capability token (validToken)', pattern: /(?<![\w.])validToken\s*\(/ },
  // Only the CHECKING side of the guest upload token is a guard
  // (peek/consume, or hashing a presented token to compare it).
  // mintGuestUploadToken is issuance — a route that mints a
  // token for its guest is not guarded by it.
  { name: 'guest upload token (lib/guest-upload-token)', pattern: /(?<![\w.])(?:peek|consume|hash)GuestUploadToken\s*\(/ },
  // Shared-secret header (client-error reporter: the key when set, else the
  // route's own same-origin check — lib/../app/api/alerts/client-error).
  // A configuration value, not a callable: bare identifier, stripped code
  // only (never a comment, import or string/template literal).
  { name: 'client-error shared key (CLIENT_ERROR_TOKEN)', pattern: /\bCLIENT_ERROR_TOKEN\b/ },
  // The credential door itself: bcrypt compare behind the shared login
  // throttle (lib/login-rate-limit).
  { name: 'credential check with login throttle', pattern: /bcrypt\.compare\s*\(|(?<![\w.])checkLoginThrottle\s*\(/ },
  // Auth.js's own handler is the guard for the auth routes it serves.
  { name: 'NextAuth handlers', pattern: /=\s*handlers\b/ },
  // Production gate: email previews render sample data only and 404 in
  // production (lib/email-preview.ts emailPreviewsEnabled).
  { name: 'production gate (emailPreviewsEnabled)', pattern: /(?<![\w.])emailPreviewsEnabled\s*\(/ },
]

// ---------------------------------------------------------------------------
// Source normalisation: strip comments and import/export-from statements,
// and blank the CONTENTS of string and template literals, so a guard
// pattern can only match a real call site in real code. A `//` inside a
// string is not a comment (the scanner tracks string state first), and a
// guard named inside a string or template literal no longer counts.
// Code inside a template `${...}` expression IS real code: it is kept
// and scanned, so a real guard call there still counts. Literal
// delimiters (quotes / backticks / `${` / `}`) are preserved and blanked
// contents keep their newlines, so positions and line numbers survive.
// ---------------------------------------------------------------------------

export function stripCommentsAndImports(source: string): string {
  let out = ''
  let i = 0
  // Stack of scanner states. 'code' frames carry a brace depth so a `}` that
  // closes a template `${ … }` returns to the template, not to plain code.
  const stack: { kind: 'code' | 'sq' | 'dq' | 'tpl' | 're'; braces: number; inClass?: boolean }[] = [
    { kind: 'code', braces: 0 },
  ]
  const top = () => stack[stack.length - 1]
  while (i < source.length) {
    const c = source[i]
    const next = source[i + 1] ?? ''
    const state = top()
    if (state.kind === 're') {
      if (c === '\\') {
        out += '  '
        i += 2
        continue
      }
      if (c === '\n') {
        // Unterminated regex (cannot happen in valid code): bail to code.
        stack.pop()
        out += c
        i += 1
        continue
      }
      if (c === '[') state.inClass = true
      else if (c === ']') state.inClass = false
      else if (c === '/' && !state.inClass) {
        out += c
        stack.pop()
        i += 1
        // Consume the flag letters (g, i, m, ...) as ordinary code.
        while (i < source.length && /[a-z]/.test(source[i])) {
          out += source[i]
          i += 1
        }
        continue
      }
      out += ' '
      i += 1
      continue
    }
    if (state.kind === 'sq' || state.kind === 'dq') {
      const quote = state.kind === 'sq' ? "'" : '"'
      if (c === '\\') {
        out += '  '
        i += 2
        continue
      }
      if (c === quote) {
        out += c
        stack.pop()
      } else {
        out += c === '\n' ? '\n' : ' '
      }
      i += 1
      continue
    }
    if (state.kind === 'tpl') {
      if (c === '\\') {
        out += '  '
        i += 2
        continue
      }
      if (c === '`') {
        out += c
        stack.pop()
        i += 1
        continue
      }
      if (c === '$' && next === '{') {
        out += c + next
        stack.push({ kind: 'code', braces: 0 })
        i += 2
        continue
      }
      out += c === '\n' ? '\n' : ' '
      i += 1
      continue
    }
    // code
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' '
        i += 1
      }
      continue
    }
    if (c === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' '
        i += 1
      }
      out += '  '
      i += 2
      continue
    }
    if (c === '/') {
      // A `/` starts a regex literal when the previous significant token
      // cannot end an expression (standard heuristic); otherwise it is
      // division and stays ordinary code. Regex contents are blanked
      // like string contents: a guard named in a regex is a mention.
      let j = out.length - 1
      while (j >= 0 && (out[j] === ' ' || out[j] === '\n' || out[j] === '\t')) j -= 1
      const prev = j >= 0 ? out[j] : ''
      const prevWord = /[\w$]/.test(prev) ? out.slice(0, j + 1).match(/[\w$]+$/)?.[0] ?? '' : ''
      const regexKeywords = new Set([
        'return', 'typeof', 'case', 'delete', 'void', 'in', 'instanceof', 'new', 'await', 'yield', 'else', 'do', 'throw',
      ])
      const canStartRegex =
        prev === '' ||
        regexKeywords.has(prevWord) ||
        (!/[\w$)"'`\]]/.test(prev) && prev !== '}')
      if (canStartRegex) {
        stack.push({ kind: 're', braces: 0 })
        out += c
        i += 1
        continue
      }
    }
    if (c === "'") stack.push({ kind: 'sq', braces: 0 })
    else if (c === '"') stack.push({ kind: 'dq', braces: 0 })
    else if (c === '`') stack.push({ kind: 'tpl', braces: 0 })
    else if (c === '{') state.braces += 1
    else if (c === '}') {
      if (state.braces === 0 && stack.length > 1) {
        stack.pop()
        out += c
        i += 1
        continue
      }
      state.braces -= 1
    }
    out += c
    i += 1
  }
  return out
    // import … from '…' (including multiline and `import type`)
    .replace(/(^|\n)[ \t]*import\s+(?:type\s+)?[\s\S]*?from\s*['"][^'"]*['"][ \t]*;?/g, '$1')
    // side-effect import '…'
    .replace(/(^|\n)[ \t]*import\s*['"][^'"]*['"][ \t]*;?/g, '$1')
    // export { … } from '…' / export * from '…' re-exports name other
    // modules' symbols, never call them
    .replace(/(^|\n)[ \t]*export\s+(?:type\s+)?(?:\{[\s\S]*?\}|\*(?:\s+as\s+\w+)?)\s*from\s*['"][^'"]*['"][ \t]*;?/g, '$1')
}

// Extract one named function's body text from a source file, so a delegated
// pin can require the guard call to sit INSIDE that function — not anywhere
// in the file, and not in an unused import (imports are stripped first).
export function functionBody(source: string, name: string): string | null {
  const code = stripCommentsAndImports(source)
  const call = new RegExp(`\\b${name}\\s*\\(`).exec(code)
  if (!call) return null
  const open = code.indexOf('{', call.index)
  if (open === -1) return null
  let depth = 0
  let i = open
  let quote: string | null = null
  while (i < code.length) {
    const c = code[i]
    if (quote) {
      if (c === '\\') i += 1
      else if (c === quote) quote = null
    } else if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return code.slice(open, i + 1)
    }
    i += 1
  }
  return null
}

// Routes whose guard lives in the lib handler they delegate to: the route
// file must make the delegating CALL, and the guard call must sit INSIDE the
// named lib function's body. Both halves are pinned, so removing either —
// or leaving the guard as an unused import / a call in some other function —
// breaks this test.
const DELEGATED_GUARDS: {
  route: string
  call: RegExp
  file: string
  fn: string
  guard: RegExp
  name: string
}[] = [
  {
    route: 'app/api/cron/refresh/route.ts',
    call: /(?<![\w.])handleRefreshRequest\s*\(/,
    file: 'lib/cron-refresh.ts',
    fn: 'handleRefreshRequest',
    guard: /(?<![\w.])cronAuthorized\s*\(/,
    name: 'cron secret (cronAuthorized in lib/cron-refresh handleRefreshRequest)',
  },
  {
    route: 'app/api/cron/refresh/[chunk]/route.ts',
    call: /(?<![\w.])handleRefreshRequest\s*\(/,
    file: 'lib/cron-refresh.ts',
    fn: 'handleRefreshRequest',
    guard: /(?<![\w.])cronAuthorized\s*\(/,
    name: 'cron secret (cronAuthorized in lib/cron-refresh handleRefreshRequest)',
  },
  {
    route: 'app/api/app/v1/auth/login/route.ts',
    call: /(?<![\w.])loginWithPassword\s*\(/,
    file: 'lib/app-auth.ts',
    fn: 'loginWithPassword',
    guard: /(?<![\w.])checkLoginThrottle\s*\(/,
    name: 'credential check with login throttle (delegated to lib/app-auth loginWithPassword)',
  },
]

// Pins on lib functions whose callers rely on what the function does with
// identity, checked against the function's own body. NOTE: the actor() pin
// proves only that actor() still CONSULTS the session for signed-in users.
// app/api/together is public-with-reasons (guest-actor by design) — this pin
// does not make it, or actor(), a guard.
const LIB_FUNCTION_PINS: { file: string; fn: string; guard: RegExp; name: string }[] = [
  {
    file: 'lib/cron-refresh.ts',
    fn: 'handleRefreshRequest',
    guard: /(?<![\w.])cronAuthorized\s*\(/,
    name: 'cronAuthorized call inside handleRefreshRequest',
  },
  {
    file: 'lib/together-server.ts',
    fn: 'actor',
    guard: /(?<![\w.])getSessionUser\s*\(/,
    name: 'getSessionUser call inside actor',
  },
]

export function libPinHolds(libSource: string, pin: { fn: string; guard: RegExp }): boolean {
  const body = functionBody(libSource, pin.fn)
  return body !== null && pin.guard.test(body)
}

// Intentionally public routes. Every entry needs a reason a reviewer can
// check against the route's code — stating the actual abuse controls
// present, or their absence honestly. An entry whose route gains an enforced
// guard, or stops existing, fails this test so the list cannot silently rot.
//
// sessionUse:
//   undefined            — the route references no guard at all.
//   'optional'           — the route CALLS getSessionUser() only optionally
//                          (personalisation/attribution; it fully works
//                          signed-out). No other guard may be referenced.
//   'delegated-optional' — identity is delegated to a lib function that
//                          consults the session but proceeds as a guest
//                          without one (lib/together-server actor()).
//   'optional-app'       — the route CALLS authenticateAppRequest()
//                          only optionally (a bearer adds the viewer's
//                          own follow state; it fully works signed-out).
//                          No other guard may be referenced.
type PublicEntry = { reason: string; sessionUse?: 'optional' | 'delegated-optional' | 'optional-app' }

const PUBLIC_WITH_REASONS: Record<string, PublicEntry> = {
  'app/api/collections/judge/route.ts': {
    reason:
      'Guest collections judge door: it must work signed-out so device-kept guest collections can be judged against live public rows; it returns only judged public snapshots/tombstones for ids the caller already holds, never account data. Abuse controls: per-IP rate limit 30/min via takePublicIpLimit, 256KB body cap, 500 total event ids cap, no-store responses. Caveats: per-IP only; limiter fails open on counter errors.',
  },
  'app/api/app/v1/promoters/[id]/route.ts': {
    reason:
      'Public promoter page for the native app with OPTIONAL app-bearer use: it fully works signed-out (the same public profile and board events the organiser page shows everyone); authenticateAppRequest() only adds the viewer\u2019s own following flag and never gates the handler. Abuse controls: the public-promoter judgement (private/test/consumer ids are the same 404), a per-IP rate limit of 120 calls a minute via takePublicIpLimit (lib/public-rate-limit), and no-store responses. Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
    sessionUse: 'optional-app',
  },
  'app/api/app/v1/venues/[id]/route.ts': {
    reason:
      'Public venue page for the native app with OPTIONAL app-bearer use: it fully works signed-out (the same public venue fields and board events the venue page shows everyone; contact email and the follower tally never leave); authenticateAppRequest() only adds the viewer\u2019s own following flag and never gates the handler. Abuse controls: a per-IP rate limit of 120 calls a minute via takePublicIpLimit (lib/public-rate-limit) and no-store responses. Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
    sessionUse: 'optional-app',
  },
  'app/api/[[...slug]]/route.ts': {
    reason:
      'Catch-all for unknown /api paths: it only ever returns a 404 JSON body and serves no data.',
  },
  'app/api/ai-search/route.ts': {
    reason:
      'Unauthenticated LLM-backed Ask search over the public event catalogue, public by design. Per-request bounds (query truncated to 200 chars in the route; the LLM call is capped at 300 output tokens with a 12s timeout) plus the F-06 per-IP rate limit landed in Phase 2 Job 4: takePublicIpLimit (lib/public-rate-limit, the durable takeRateLimit counter from lib/upload-rate-limit) allows 30 calls a minute per IP and answers 429 over it. Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/api/analytics/discovery-click/route.ts': {
    reason:
      'Anonymous first-party analytics beacon: records aggregate click counts only, no account data.',
  },
  'app/api/analytics/search-click/route.ts': {
    reason:
      'Anonymous first-party analytics beacon: records aggregate click counts only, no account data.',
  },
  'app/api/analytics/search/route.ts': {
    reason:
      'Anonymous first-party analytics beacon: records aggregate search counts only, no account data.',
  },
  'app/api/analytics/visit/route.ts': {
    reason:
      'Anonymous presence beacon: the visitor id is an anonymous cookie, not an account, and recording is adults-only gated in lib/audience-track.',
  },
  'app/api/auth/forgot-password/route.ts': {
    reason:
      'Public password-reset request door: it must work signed-out, always answers the same generic message, and is rate-limited per IP and per email in the route (lib/login-rate-limit).',
  },
  'app/api/app/v1/auth/google/route.ts': {
    reason:
      'Public Google sign-in exchange for the native app (lib/app-auth): it must work signed-out. It verifies the presented ID token with Google (tokeninfo, 5s timeout), requires the audience to be one of the configured native client ids (GOOGLE_APP_CLIENT_IDS), a Google issuer, and email_verified strictly true; it resolves only an already-linked Google account (no email matching, no account creation) and is attempt-capped per IP (takeGoogleAttempt, 60/hour). Until the client ids are configured it answers 501 and verifies nothing.',
  },
  'app/api/app/v1/auth/register/route.ts': {
    reason:
      'Public account registration door for the native app: it must work signed-out. It delegates to lib/account-signup registerAccount, shared with the web sign-up door — same per-IP attempt cap on the same counter (20/hour), same validation, mandatory 15+ birth year before anything is written, promoter role only with the Promoter Terms tick — and creates an unverified account, answering the app token pair plus the verify-email state.',
  },
  'app/api/app/v1/auth/forgot-password/route.ts': {
    reason:
      'Public password-reset request door for the native app: it must work signed-out, always answers the same generic message, and delegates to lib/account-flow forgotPasswordDoor — the web door\'s own caps on the same per-IP and per-email counters, so neither door can be used to walk around the other.',
  },
  'app/api/app/v1/auth/apple/route.ts': {
    reason:
      'Public Sign in with Apple exchange for the native app: it must work signed-out. It verifies the presented identity token against Apple\'s JWKS (RS256, issuer, configured audience from APPLE_APP_CLIENT_IDS, expiry, nonce binding) in lib/apple-auth-core, resolves only a linked (apple, sub) identity or creates a shell account for an unlinked Apple-verified email (never a silent email link), and is attempt-capped per IP (takeAppleAttempt, 60/hour). Until the audiences are configured it answers 501 and verifies nothing.',
  },
  'app/api/app/v1/auth/refresh/route.ts': {
    reason:
      'Public refresh-token door for the native app (lib/app-auth): it must work without a session because it IS the session renewal. The credential is an opaque 256-bit token stored only as a peppered hash (AuthToken, purpose APP_REFRESH); rotation is single-use, reuse of a live consumed token burns every live app session for the account, and failed presentations are capped per IP (600/hour, failures only) through the shared limiter. No data is served and nothing is minted without a valid token.',
  },
  'app/api/community/route.ts': {
    sessionUse: 'optional',
    reason:
      'Guest community submissions by design: POST works fully signed-out (a session only adds the unverifiedGate check for signed-in users and submitter attribution). The abuse controls live in lib/community submitCommunity: submissions are counted per contact email and per IP hash over the last 24 hours and rejected with 429 over the daily cap, every submission starts PENDING_EMAIL with approvalState PENDING, and a verification code/token is emailed to the contact address before the listing can be confirmed; guests receive only a single-use guest upload token for their photo.',
  },
  'app/api/digest/subscribe/route.ts': {
    reason:
      'Public double-opt-in digest capture for signed-out visitors: nothing is subscribed until the signed confirm link (app/api/digest/confirm, token-guarded) is used, and sends are cooled down per address in the route.',
  },
  'app/api/edge-city/route.ts': {
    reason:
      'Returns only a coarse city hint derived from the request geo headers; no account or personal data.',
  },
  'app/api/events/[id]/click/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public click beacon with OPTIONAL session use: it records an outbound ticket/info click and fully works signed-out; getSessionUser() only adds personalisation/attribution when a session exists (a per-user signal and the campaign-conversion user id) and never gates the handler. Abuse controls (Phase 2 Job 4): the shared beacon gate analyticsAllowed (lib/audience-track — its checks match those of the landing/reach beacons: bot/prefetch user-agent rejection and the same-origin sec-fetch-site check; gated requests here get a silent 204) plus a per-IP rate limit of 120 calls a minute via takePublicIpLimit (lib/public-rate-limit). Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/api/events/[id]/report/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public report-an-event with OPTIONAL session use: anyone can report; getSessionUser() only attributes the report and supplies the thanks-mail address. Abuse control: checkReportRateLimit (lib/report-rate-limit) runs for every reporter — identified reporters are counted from their stored reports, anonymous reporters by client IP — plus one-open-report-per-reason-per-event dedupe for identified reporters.',
  },
  'app/api/events/[id]/route.ts': {
    reason:
      'Public event detail from the public catalogue — the same data the event pages show everyone.',
  },
  'app/api/events/[id]/signal/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public signal beacon with OPTIONAL session use: it counts a share or itinerary add and fully works signed-out (guests add to the total only and are not de-duplicated); getSessionUser() only de-duplicates signed-in users (counted once per event) and never gates the handler. Abuse controls (Phase 2 Job 4): the shared beacon gate analyticsAllowed (lib/audience-track — its checks match those of the landing/reach beacons: bot/prefetch user-agent rejection and the same-origin sec-fetch-site check; gated requests here get a silent 204) plus a per-IP rate limit of 120 calls a minute via takePublicIpLimit (lib/public-rate-limit). Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/api/events/stats/route.ts': {
    reason: 'Public aggregate catalogue counts, served cached; no account or personal data.',
  },
  'app/api/featured/route.ts': {
    reason: 'Public featured/promoted catalogue rail — public listings only.',
  },
  'app/api/health/route.ts': {
    reason:
      'Platform health check: the body is a status word only — no environment values, connection strings or error detail (see the route comment).',
  },
  'app/api/itinerary/locate/route.ts': {
    reason:
      'Public itinerary helper: resolves coordinates for public event/listing ids and for addresses the caller itself supplies; it returns coordinates only.',
  },
  'app/api/landing/hit/route.ts': {
    reason:
      'First-party landing analytics beacon: hit kinds are allowlisted in the route and bot/prefetch traffic is rejected.',
  },
  'app/api/local/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public Local route with OPTIONAL session use in POST: guest listings are accepted by design. POST abuse controls, all in the route: a honeypot field (company) that pretends success to bots, a cap of 5 submissions per day per IP hash + contact email (recentCount >= 5 returns 429), signed-in submitters additionally pass unverifiedGate, and flagged submissions are created PENDING for review instead of published — guests are always flagged ANONYMOUS, so a guest listing is always PENDING, and a guest receives only a single-use upload token for its photo. (The GET feed is the public catalogue; its ?mine=1 branch returns 401 signed-out.)',
  },
  'app/api/local/[id]/report/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public report-a-Local-listing with OPTIONAL session use: anyone can report; getSessionUser() only attributes the report and supplies the thanks-mail address. Abuse control: checkReportRateLimit (lib/report-rate-limit) runs for every reporter — identified reporters are counted from their stored reports across both report tables, anonymous reporters by client IP — plus one-open-report-per-reason-per-listing dedupe for identified reporters.',
  },
  'app/api/local-ads/[id]/go/route.ts': {
    reason:
      'Public click-through for a live local ad: counts the click and redirects to the destination the advertiser stored for public display.',
  },
  'app/api/local-ads/itinerary/route.ts': {
    reason:
      'Public local-ad picks are advertising content attached to public itinerary events; the POST only counts impressions of live ads (ids bounded to 40 in the route). Abuse controls on the POST (Phase 2 Job 4): the shared beacon gate analyticsAllowed (lib/audience-track — its checks match those of the landing/reach beacons: bot/prefetch user-agent rejection and the same-origin sec-fetch-site check; gated requests here get a silent 204) plus its own per-IP rate limit of 10 calls a minute via takePublicIpLimit (lib/public-rate-limit; each call can increment up to 40 ad ids). Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited. The GET is a read of public picks and takes no counter.',
  },
  'app/api/local/extract/route.ts': {
    reason:
      'Unauthenticated listing-draft extraction (URL fetch / document parse plus an LLM call) for signed-out listers, public by design. Per-request bounds (10 MB upload cap and extracted text truncated to 24,000 chars in the route; fetch/parse guards in lib/local-extract) plus the F-06 per-IP rate limit landed in Phase 2 Job 4: takePublicIpLimit (lib/public-rate-limit, the durable takeRateLimit counter from lib/upload-rate-limit) allows 10 calls a minute and 60 an hour per IP and answers 429 over them. Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/api/nl/img/route.ts': {
    reason:
      'Public email image proxy: mail clients fetch with no cookies, and it serves only stored public event art through the URL guard in lib/newsletter/images (assertPublicImageUrl).',
  },
  'app/api/outings/route.ts': {
    reason:
      'Public ready-made day plans built from the public catalogue; edits recompute a plan from public events and save nothing.',
  },
  'app/api/reach/route.ts': {
    reason:
      'First-party appearance beacon: surfaces and ids are allowlisted in the route and bot/prefetch traffic is rejected.',
  },
  'app/api/search/route.ts': {
    reason: 'Public catalogue search — the same listings the public board shows everyone.',
  },
  'app/api/signup/route.ts': {
    reason:
      'Public account registration door: it must work signed-out; it creates an unverified account and sends a verification email (the verify-email route is token-guarded).',
  },
  'app/api/sponsorships/catalog/route.ts': {
    reason:
      'Public sponsorship catalogue and pricing data; the checkout and confirm routes in the same family are session-guarded separately.',
  },
  'app/api/sponsorships/quote/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public sponsorship lead capture with OPTIONAL session use: it works fully signed-out with the email supplied in the body; getSessionUser() only supplies the email/userId when a session exists and never gates the handler. It never creates a charge or a live boost. Bounds in the route: a validated email is required, the note is capped at 500 chars, and inventory/plan ids are checked against the sponsorship allowlists. Per-IP rate limit landed in Phase 2 Job 4: takePublicIpLimit (lib/public-rate-limit) allows 10 quote requests an hour per IP and answers 429 over it. Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/api/suggestions/route.ts': {
    sessionUse: 'optional',
    reason:
      'Public suggestion box with OPTIONAL session use: it works fully signed-out; getSessionUser() only pre-fills name/email and attribution (userId) when a session exists and never gates the handler. Bounds in the route: the message must be 5–4,000 chars and name/email are truncated. Per-IP rate limit landed in Phase 2 Job 4: takePublicIpLimit (lib/public-rate-limit) allows 10 suggestions an hour per IP and answers 429 over it; still no captcha. Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/api/together/route.ts': {
    sessionUse: 'delegated-optional',
    reason:
      'Guest-actor by design: plan creation and listing are the product’s public Together feature. The route delegates identity to actor() in lib/together-server, which consults getSessionUser() but, when signed out, self-issues a guest cookie identity (ensureGuestKey in lib/guest) and proceeds as a guest — a session is never required, so this route is NOT guarded. The actor() lib pin in this file keeps actor() consulting the session for signed-in users; it does not change this classification.',
  },
  'app/api/venues/[id]/signal/route.ts': {
    reason:
      'Public venue-profile signal beacon: it only increments the allowlisted metric kinds named in the route. Abuse controls (Phase 2 Job 4): the shared beacon gate analyticsAllowed (lib/audience-track — its checks match those of the landing/reach beacons: bot/prefetch user-agent rejection and the same-origin sec-fetch-site check; gated requests here get a silent 204) plus a per-IP rate limit of 120 calls a minute via takePublicIpLimit (lib/public-rate-limit). Caveats: per-IP only; the limiter fails open on counter errors; requests with no trustworthy client IP are not limited.',
  },
  'app/s/[code]/route.ts': {
    reason:
      'Public short-link redirector: the code is the capability (a random share code) and the destination is a public event page.',
  },
  'app/sitemap.xml/route.ts': { reason: 'Public sitemap index, by design — it exists for crawlers.' },
  'app/sitemaps/events/[page]/route.ts': {
    reason: 'Public events sitemap page, by design — it exists for crawlers.',
  },
  'app/sitemaps/guides.xml/route.ts': {
    reason: 'Public guides sitemap, by design — it exists for crawlers.',
  },
}

const repoRoot = new URL('../', import.meta.url)

function readRepo(rel: string): string {
  return readFileSync(new URL(rel, repoRoot), 'utf8')
}

// Which repo-relative paths are route handlers? App Router handlers
// (route.ts / route.js anywhere under app/) and Pages Router API handlers
// (any source file under pages/api/). No route.js or pages/api handler
// exists today — the walk must still SEE them the day one is added, so the
// census can never silently pass because the tree shape changed.
export function isRouteFile(rel: string): boolean {
  if (/^app\/(?:.*\/)?route\.(?:ts|js)$/.test(rel)) return true
  if (/^pages\/api\/.+\.(?:ts|tsx|js|jsx)$/.test(rel)) return true
  return false
}

function walk(dir: URL, out: string[]): string[] {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue
    const child = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir)
    if (entry.isDirectory()) walk(child, out)
    else {
      const rel = child.pathname.replace(repoRoot.pathname, '')
      if (isRouteFile(rel)) out.push(rel)
    }
  }
  return out
}

function routeFiles(): string[] {
  return [...new Set(walk(repoRoot, []))].sort()
}

export function guardNamesFor(
  route: string,
  source: string,
  delegatedSource: (file: string) => string | null,
): string[] {
  const code = stripCommentsAndImports(source)
  const names = GUARDS.filter((g) => g.pattern.test(code)).map((g) => g.name)
  for (const d of DELEGATED_GUARDS) {
    if (d.route !== route || !d.call.test(code)) continue
    const lib = delegatedSource(d.file)
    if (lib && libPinHolds(lib, d)) names.push(d.name)
  }
  return names
}

export type Classification =
  | { kind: 'guarded'; guards: string[] }
  | { kind: 'public'; reason: string }
  | { kind: 'unguarded' }

export function classifyRoute(
  route: string,
  source: string,
  delegatedSource: (file: string) => string | null,
  publicList: Record<string, PublicEntry> = PUBLIC_WITH_REASONS,
): Classification {
  const entry = publicList[route]
  if (entry) return { kind: 'public', reason: entry.reason }
  const guards = guardNamesFor(route, source, delegatedSource)
  return guards.length ? { kind: 'guarded', guards } : { kind: 'unguarded' }
}

export function unguardedRoutes(
  routes: { route: string; source: string }[],
  delegatedSource: (file: string) => string | null,
  publicList: Record<string, PublicEntry> = PUBLIC_WITH_REASONS,
): string[] {
  return routes
    .filter(({ route, source }) => classifyRoute(route, source, delegatedSource, publicList).kind === 'unguarded')
    .map(({ route }) => route)
}

// Why a PUBLIC_WITH_REASONS entry does not match its route's actual source
// (empty list = the entry is honest). An entry for a route with an enforced
// guard is stale — the route belongs in the guarded census instead.
export function publicEntryProblems(
  route: string,
  source: string,
  delegatedSource: (file: string) => string | null,
  entry: PublicEntry,
): string[] {
  const problems: string[] = []
  const names = guardNamesFor(route, source, delegatedSource)
  const code = stripCommentsAndImports(source)
  if (!entry.sessionUse) {
    if (names.length) {
      problems.push(
        `${route} is listed as public with no session use but references guard(s): ${names.join(', ')} — remove the entry (it is guarded) or, if the session use is optional, mark it sessionUse: 'optional' with an honest reason`,
      )
    }
    return problems
  }
  const allowed = new Set(
    entry.sessionUse === 'optional-app'
      ? ['app bearer token (authenticateAppRequest)']
      : ['session user (getSessionUser)'],
  )
  const extra = names.filter((n) => !allowed.has(n))
  if (extra.length) {
    problems.push(
      `${route} is listed as public with optional session use but references enforced guard(s): ${extra.join(', ')} — it belongs in the guarded census, not on the public list`,
    )
  }
  if (entry.sessionUse === 'optional' && !/(?<![\w.])getSessionUser\s*\(/.test(code)) {
    problems.push(
      `${route} is marked sessionUse: 'optional' but never calls getSessionUser() in code — drop the marker or fix the entry`,
    )
  }
  if (entry.sessionUse === 'optional-app' && !/(?<![\w.])authenticateAppRequest\s*\(/.test(code)) {
    problems.push(
      `${route} is marked sessionUse: 'optional-app' but never calls authenticateAppRequest() in code — drop the marker or fix the entry`,
    )
  }
  if (entry.sessionUse === 'delegated-optional' && !/(?<![\w.])actor\s*\(/.test(code)) {
    problems.push(
      `${route} is marked sessionUse: 'delegated-optional' but never calls actor() in code — drop the marker or fix the entry`,
    )
  }
  return problems
}

const delegatedFromRepo = (file: string) => {
  try {
    return readRepo(file)
  } catch {
    return null
  }
}

test('every route handler is guard-classified or public-with-reasons — nothing unclassified', () => {
  const routes = routeFiles().map((route) => ({ route, source: readRepo(route) }))
  assert.ok(routes.length >= 170, `expected at least the inventoried 170 route handlers, found ${routes.length}`)
  const unguarded = unguardedRoutes(routes, delegatedFromRepo)
  assert.deepEqual(
    unguarded,
    [],
    `route handlers with no recognised guard and no public-with-reasons entry:\n${unguarded.join('\n')}\n` +
      'Guard the route, or add it to PUBLIC_WITH_REASONS in lib/guard-coverage.test.ts with a checkable reason.',
  )
  // Census: guard-called routes and public-with-reasons routes are
  // reported separately — an optional session call never inflates the
  // guard-called count. ("Guard-called" is exactly what is proven: a
  // guard is called in the file or delegated to — see the header on
  // what this does NOT prove about per-method enforcement.)
  const byGuard = new Map<string, number>()
  let guardedCount = 0
  let publicCount = 0
  for (const { route, source } of routes) {
    const c = classifyRoute(route, source, delegatedFromRepo)
    if (c.kind === 'guarded') {
      guardedCount += 1
      for (const g of c.guards) byGuard.set(g, (byGuard.get(g) ?? 0) + 1)
    } else if (c.kind === 'public') publicCount += 1
  }
  assert.equal(guardedCount + publicCount, routes.length, 'census must account for every route handler')
  // Pinned category counts. Updating either pin is a deliberate, reviewed
  // act: it must happen in the same change that adds/removes a route or
  // reclassifies one, never as a drive-by to make this test pass.
  assert.equal(guardedCount, 149, 'guard-called count changed — see the pin comment above')
  assert.equal(publicCount, 46, 'public-with-reasons count changed — see the pin comment above')
  console.log(
    `guard census: ${routes.length} route handlers — ${guardedCount} guard-called, ${publicCount} public-with-reasons`,
  )
  for (const [name, n] of [...byGuard.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  guarded by ${name}: ${n}`)
  }
})

test('the public-with-reasons list is exact: every entry exists, has a reason, and matches its route', () => {
  const existing = new Set(routeFiles())
  for (const [route, entry] of Object.entries(PUBLIC_WITH_REASONS)) {
    assert.ok(existing.has(route), `public-listed route no longer exists: ${route} — remove the stale entry`)
    assert.ok(
      entry.reason.trim().length >= 20,
      `public entry for ${route} needs a real reason, not a placeholder`,
    )
    const problems = publicEntryProblems(route, readRepo(route), delegatedFromRepo, entry)
    assert.deepEqual(problems, [], problems.join('\n'))
  }
})

test('delegated guards still guard: the lib handlers behind delegating routes keep their checks', () => {
  for (const d of DELEGATED_GUARDS) {
    const lib = delegatedFromRepo(d.file)
    assert.ok(
      lib && libPinHolds(lib, d),
      `${d.file} must keep ${d.guard} as a call INSIDE ${d.fn}() — ${d.route} delegates its guard there`,
    )
    assert.ok(
      d.call.test(stripCommentsAndImports(readRepo(d.route))),
      `${d.route} must keep delegating via ${d.call}`,
    )
  }
})

test('lib function pins hold inside the named function bodies', () => {
  for (const pin of LIB_FUNCTION_PINS) {
    const lib = delegatedFromRepo(pin.file)
    assert.ok(lib && libPinHolds(lib, pin), `${pin.file} must keep ${pin.name}`)
  }
})

// Self-check: the inventory above must actually catch a new unguarded route,
// and must not be fooled by mentions. These fixtures are in-memory only —
// no fake route ever lands in the tree.
test('self-check: a fake unguarded route is reported, guarded and public fakes are not', () => {
  const noLib = () => null
  const fakeUnguarded = {
    route: 'app/api/fake-unguarded/route.ts',
    source: `import { NextResponse } from 'next/server'\nexport async function GET() { return NextResponse.json({ secret: true }) }`,
  }
  const fakeGuarded = {
    route: 'app/api/fake-guarded/route.ts',
    source: `import { getSessionUser } from '@/lib/session'\nexport async function GET() { const me = await getSessionUser(); if (!me) return new Response(null, { status: 401 }); return Response.json({}) }`,
  }
  const fakeCron = {
    route: 'app/api/cron/fake/route.ts',
    source: `import { cronAuthorized } from '@/lib/cron-auth'\nexport async function GET(req: Request) { if (!cronAuthorized(req)) return new Response(null, { status: 403 }); return Response.json({}) }`,
  }
  const fakePublic = {
    route: 'app/api/fake-public/route.ts',
    source: `export async function GET() { return new Response('ok') }`,
  }
  const publicList = {
    ...PUBLIC_WITH_REASONS,
    [fakePublic.route]: { reason: 'Fixture: intentionally public for the self-check.' },
  }
  assert.deepEqual(unguardedRoutes([fakeUnguarded], noLib), [fakeUnguarded.route])
  assert.deepEqual(unguardedRoutes([fakeGuarded, fakeCron], noLib), [])
  assert.deepEqual(unguardedRoutes([fakePublic], noLib, publicList), [])
  assert.deepEqual(unguardedRoutes([fakeUnguarded, fakeGuarded, fakeCron, fakePublic], noLib, publicList), [
    fakeUnguarded.route,
  ])
})

test('self-check: a comment-only or import-only guard mention does NOT classify a route as guarded', () => {
  const noLib = () => null
  const commentOnly = {
    route: 'app/api/fake-comment/route.ts',
    source: [
      `// This route is protected: getSessionUser() is checked and requireAdmin() runs first.`,
      `/* cronAuthorized(req) and verifyTurnstile(token) are also enforced here. */`,
      `export async function GET() { return Response.json({ secret: true }) }`,
    ].join('\n'),
  }
  const importOnly = {
    route: 'app/api/fake-import/route.ts',
    source: [
      `import { getSessionUser } from '@/lib/session'`,
      `import { cronAuthorized } from '@/lib/cron-auth'`,
      `export async function GET() { return Response.json({ secret: true }) }`,
    ].join('\n'),
  }
  const reExportOnly = {
    route: 'app/api/fake-reexport/route.ts',
    source: `export { getSessionUser } from '@/lib/session'\nexport async function GET() { return Response.json({ secret: true }) }`,
  }
  assert.deepEqual(unguardedRoutes([commentOnly, importOnly, reExportOnly], noLib), [
    commentOnly.route,
    importOnly.route,
    reExportOnly.route,
  ])
  // The stripped source really has the mentions removed, not just unmatched.
  assert.equal(stripCommentsAndImports(commentOnly.source).includes('getSessionUser'), false)
  assert.equal(stripCommentsAndImports(importOnly.source).includes('getSessionUser'), false)
})

test('self-check: a guard named only inside a string or template literal does NOT classify a route as guarded', () => {
  const noLib = () => null
  const stringMention = {
    route: 'app/api/fake-string-mention/route.ts',
    source: [
      `const help = "call getSessionUser() first"`,
      `export async function GET() { return Response.json({ help }) }`,
    ].join('\n'),
  }
  const templateMention = {
    route: 'app/api/fake-template-mention/route.ts',
    source: [
      'const help = `call getSessionUser() first`',
      `export async function GET() { return Response.json({ help }) }`,
    ].join('\n'),
  }
  const cronSecretString = {
    route: 'app/api/fake-cron-string/route.ts',
    source: `export async function GET() { return Response.json({ error: 'CRON_SECRET missing' }) }`,
  }
  const clientErrorTokenString = {
    route: 'app/api/fake-client-error-string/route.ts',
    source: `export async function GET() { return Response.json({ error: "CLIENT_ERROR_TOKEN not configured" }) }`,
  }
  const handlersString = {
    route: 'app/api/fake-handlers-string/route.ts',
    source: [
      `const note = "the auth routes are exported as = handlers from auth.ts"`,
      `export async function GET() { return Response.json({ note }) }`,
    ].join('\n'),
  }
  assert.deepEqual(
    unguardedRoutes([stringMention, templateMention, cronSecretString, clientErrorTokenString, handlersString], noLib),
    [stringMention.route, templateMention.route, cronSecretString.route, clientErrorTokenString.route, handlersString.route],
  )
  // The stripped source really has the literal contents blanked.
  assert.equal(stripCommentsAndImports(stringMention.source).includes('getSessionUser'), false)
  assert.equal(stripCommentsAndImports(templateMention.source).includes('getSessionUser'), false)
  assert.equal(stripCommentsAndImports(cronSecretString.source).includes('CRON_SECRET'), false)
  // But a REAL guard call inside a template ${...} expression still counts:
  // that part of a template is code, not literal text.
  const templateExpressionCall = {
    route: 'app/api/fake-template-call/route.ts',
    source: [
      'export async function GET() {',
      '  const label = `user: ${await getSessionUser()}`',
      '  return Response.json({ label })',
      '}',
    ].join('\n'),
  }
  assert.deepEqual(unguardedRoutes([templateExpressionCall], noLib), [])
  assert.equal(stripCommentsAndImports(templateExpressionCall.source).includes('getSessionUser'), true)
})

test('self-check: a regex literal holding a quote does not desync stripping, and a guard named in a regex does not count', () => {
  const noLib = () => null
  // Mirrors the promoter CSV export routes: the cell-quoting regex and
  // template contain quote characters, and the REAL getSessionUser()
  // call after them must still be seen.
  const regexQuoteGuarded = {
    route: 'app/api/fake-regex-quote/route.ts',
    source: [
      'const cell = (value: unknown) => {',
      '  const text = value == null ? \'\' : String(value)',
      '  return /[",\\n\\r]/.test(text) ? `\"${text.replace(/\"/g, \'""\')}\"` : text',
      '}',
      'export async function GET() { const me = await getSessionUser(); if (!me) return new Response(null, { status: 401 }); return Response.json({}) }',
    ].join('\n'),
  }
  assert.deepEqual(unguardedRoutes([regexQuoteGuarded], noLib), [])
  // A guard named only inside a regex literal is a mention, not a call.
  const regexMention = {
    route: 'app/api/fake-regex-mention/route.ts',
    source: [
      'const pattern = /getSessionUser\\(\\)/',
      'export async function GET() { return Response.json({ pattern: String(pattern) }) }',
    ].join('\n'),
  }
  assert.deepEqual(unguardedRoutes([regexMention], noLib), [regexMention.route])
  assert.equal(stripCommentsAndImports(regexMention.source).includes('getSessionUser'), false)
  // Division is not a regex: code after it is still scanned.
  const division = {
    route: 'app/api/fake-division/route.ts',
    source: 'export async function GET() { const half = 10 / 2; const me = await getSessionUser(); return Response.json({ half, me }) }',
  }
  assert.deepEqual(unguardedRoutes([division], noLib), [])
})

test('self-check: a guard called only optionally is public-with-reasons, never guarded', () => {
  const noLib = () => null
  // Mirrors the real optional-session beacons: the handler fully works
  // signed-out; the session only personalises the recording.
  const fakeOptional = {
    route: 'app/api/fake-optional/route.ts',
    source: [
      `import { getSessionUser } from '@/lib/session'`,
      `export async function POST() {`,
      `  const me = await getSessionUser().catch(() => null)`,
      `  await recordThing(me?.id ?? null)`,
      `  return Response.json({ ok: true })`,
      `}`,
    ].join('\n'),
  }
  const entry: PublicEntry = {
    sessionUse: 'optional',
    reason: 'Fixture: optional session use only; the handler fully works signed-out.',
  }
  const publicList = { ...PUBLIC_WITH_REASONS, [fakeOptional.route]: entry }
  // Without a public entry the call pattern alone would count it as guarded…
  assert.equal(classifyRoute(fakeOptional.route, fakeOptional.source, noLib).kind, 'guarded')
  // …but classified honestly, with the entry, it is public — not guarded.
  assert.equal(classifyRoute(fakeOptional.route, fakeOptional.source, noLib, publicList).kind, 'public')
  assert.deepEqual(publicEntryProblems(fakeOptional.route, fakeOptional.source, noLib, entry), [])
  // An "optional" entry may not smuggle in an enforced guard.
  const smuggled = {
    route: fakeOptional.route,
    source: `${fakeOptional.source}\nconst gate = requireAdmin()`,
  }
  assert.ok(publicEntryProblems(smuggled.route, smuggled.source, noLib, entry).length > 0)
  // Nor may an optional entry survive on a route that never calls the session.
  const noSession = { route: fakeOptional.route, source: `export async function POST() { return Response.json({ ok: true }) }` }
  assert.ok(publicEntryProblems(noSession.route, noSession.source, noLib, entry).length > 0)
})

test('self-check: delegated pins anchor inside the named lib function, not anywhere in the file', () => {
  const pin = LIB_FUNCTION_PINS[0] // cronAuthorized inside handleRefreshRequest
  const unusedImport = [
    `import { cronAuthorized } from '@/lib/cron-auth'`,
    `export async function handleRefreshRequest() { return Response.json({}) }`,
  ].join('\n')
  const calledElsewhere = [
    `import { cronAuthorized } from '@/lib/cron-auth'`,
    `function other(req: Request) { return cronAuthorized(req) }`,
    `export async function handleRefreshRequest() { return Response.json({}) }`,
  ].join('\n')
  const calledInside = [
    `import { cronAuthorized } from '@/lib/cron-auth'`,
    `export async function handleRefreshRequest(req: Request) { if (!cronAuthorized(req)) return new Response(null, { status: 403 }); return Response.json({}) }`,
  ].join('\n')
  const commentedInside = [
    `export async function handleRefreshRequest() {`,
    `  // cronAuthorized(req) is enforced here`,
    `  return Response.json({})`,
    `}`,
  ].join('\n')
  assert.equal(libPinHolds(unusedImport, pin), false)
  assert.equal(libPinHolds(calledElsewhere, pin), false)
  assert.equal(libPinHolds(commentedInside, pin), false)
  assert.equal(libPinHolds(calledInside, pin), true)

  const actorPin = LIB_FUNCTION_PINS[1] // getSessionUser inside actor
  const actorWithout = [
    `import { getSessionUser } from '@/lib/session'`,
    `async function claimGuest() { return getSessionUser() }`,
    `export async function actor() { return { userId: null, guestKey: 'g', name: 'Guest' } }`,
  ].join('\n')
  const actorWith = [
    `export async function actor() { const me = await getSessionUser().catch(() => null); return { userId: me?.id ?? null } }`,
  ].join('\n')
  assert.equal(libPinHolds(actorWithout, actorPin), false)
  assert.equal(libPinHolds(actorWith, actorPin), true)
})

test('self-check: the walk sees route.js and pages/api handlers, not just route.ts', () => {
  assert.equal(isRouteFile('app/api/things/route.ts'), true)
  assert.equal(isRouteFile('app/api/things/route.js'), true)
  assert.equal(isRouteFile('app/things/route.ts'), true)
  assert.equal(isRouteFile('pages/api/hello.ts'), true)
  assert.equal(isRouteFile('pages/api/nested/world.js'), true)
  assert.equal(isRouteFile('app/things/page.tsx'), false)
  assert.equal(isRouteFile('pages/apiary/hello.ts'), false)
  assert.equal(isRouteFile('pages/hello.ts'), false)
  // Fixture-only: no assertion about what the real tree contains today.
  // A legitimate route.js or pages/api handler added tomorrow must be
  // picked up by the census, not fail this self-check for existing.
})

test('self-check: documented heuristic residual — a regex in expression-statement position is treated as division', () => {
  const noLib = () => null
  // DOCUMENTED HEURISTIC RESIDUAL (see the header bound): the
  // previous-token heuristic treats a regex in expression-statement
  // position — after `)`, `]`, `}`, or a keyword outside the
  // recognised set — as division, leaving its contents scannable.
  // These fixtures pin the classification the shipped scanner
  // ACTUALLY produces in each position, so the residual stays
  // visible in the suite. The `)` and `}` assertions are NOT passes
  // to be proud of: the scanner is fooled there, and the assertions
  // say so. If a future scanner improvement changes any position's
  // behaviour, its assertion fails and must be updated deliberately,
  // together with the header bound.

  // Position 1: after `)` — `if (ok) /getSessionUser()/.test(x)`.
  // KNOWN RESIDUAL: treated as division, the regex contents stay
  // scannable, so the guard-shaped text inside the regex classifies
  // this otherwise-unguarded route as guarded.
  const afterParen = {
    route: 'app/api/fake-residual-paren/route.ts',
    source: [
      'export async function GET() {',
      "  const label = 'x'",
      '  if (ok) /getSessionUser()/.test(label)',
      '  return Response.json({ secret: true })',
      '}',
    ].join('\n'),
  }
  assert.equal(stripCommentsAndImports(afterParen.source).includes('getSessionUser'), true)
  assert.deepEqual(unguardedRoutes([afterParen], noLib), [])

  // Position 2: statement-leading regex after a block (after `}`).
  // KNOWN RESIDUAL: the same misjudgement — treated as division, the
  // regex contents stay scannable and classify this
  // otherwise-unguarded route as guarded.
  const afterBlock = {
    route: 'app/api/fake-residual-block/route.ts',
    source: [
      'export async function GET() {',
      '  if (ready) { touch() }',
      "  /getSessionUser()/.test('x')",
      '  return Response.json({ secret: true })',
      '}',
    ].join('\n'),
  }
  assert.equal(stripCommentsAndImports(afterBlock.source).includes('getSessionUser'), true)
  assert.deepEqual(unguardedRoutes([afterBlock], noLib), [])

  // Position 3: after `throw` — `throw` IS in the recognised keyword
  // set, so `throw /CRON_SECRET/.test(x)` opens a real regex state:
  // its contents are blanked, the guard-shaped text inside does NOT
  // count, and the route is classified unguarded.
  const afterThrow = {
    route: 'app/api/fake-residual-throw/route.ts',
    source: [
      'export async function GET() {',
      "  throw /CRON_SECRET/.test(x) ? new Error('denied') : new Error('also denied')",
      '}',
    ].join('\n'),
  }
  assert.equal(stripCommentsAndImports(afterThrow.source).includes('CRON_SECRET'), false)
  assert.deepEqual(unguardedRoutes([afterThrow], noLib), [afterThrow.route])
})
