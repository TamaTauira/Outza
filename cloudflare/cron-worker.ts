/**
 * Cloudflare Phase 1 — STAGING cron Worker (vibepeep-staging-cron).
 *
 * Replaces Vercel Cron for the 26 schedules in vercel.json when (and
 * only when) the app runs on Cloudflare. Full mapping table and the
 * reasoning per job: docs/cloudflare-cron-mapping.md.
 *
 * SAFETY POSTURE (staging): every job is DISABLED by default.
 * WARNING: /api/cron/synthetic probes the canonical PRODUCTION
 * site URLs, not staging (see docs/cloudflare-cron-mapping.md).
 * It is not a first-enable candidate; enabling it here would probe
 * production hourly. No job in this map is safe to enable until
 * its class preconditions in the mapping doc are met. A cron
 * trigger firing here logs a no-op and returns unless its path is
 * listed in the CRON_ENABLED_PATHS var (comma-separated, empty by
 * default in wrangler.cron.jsonc). Nothing in staging may touch
 * production data or send email: the jobs below ingest, write the
 * database, and/or send mail, so enabling one requires (a) the app
 * Worker bound to the Neon *staging* branch, and (b) for mail jobs,
 * staging-only SMTP/Resend credentials — see the runbook.
 *
 * 48-HOUR REFRESH PARITY: the 13 refresh chunks trigger DAILY at
 * 20:02–20:29 UTC exactly as in vercel.json, and the app itself
 * epoch-gates them to one burst per 48 hours
 * (lib/refresh-cadence.ts, enforced in lib/cron-refresh.ts for
 * cron-secret calls). This Worker must therefore:
 *   - call the plain path with the CRON_SECRET bearer and NO query
 *     string — `?force=1` bypasses the 48-hour gate and must never
 *     be added here;
 *   - never "helpfully" convert the daily trigger into a 48-hour
 *     cron expression (cron cannot express it, and the in-app gate
 *     is the single source of truth — reverting to hourly refresh at
 *     the live-domain move is an app-side change).
 *
 * QUEUE DESIGN: scheduled() only enqueues { path, scheduledTime }
 * onto the CRON_QUEUE queue; the queue consumer performs the HTTP
 * call to the app Worker over the APP service binding. Reasons:
 * cron triggers have no retries, queue messages do (with a DLQ);
 * long ingest chunks (up to the routes' 300s budget) run in the
 * consumer, not the scheduled handler; and the queue gives a
 * visible backlog instead of silently dropped firings. One message
 * per firing, max_batch_size 1, so chunks keep their vercel.json
 * spacing semantics and never fan out in parallel.
 */

// Minimal local types so this file typechecks without adding
// @cloudflare/workers-types to the app dependency tree.
interface CronEnv {
  APP: { fetch(input: string, init?: RequestInit): Promise<Response> };
  CRON_QUEUE: { send(body: CronMessage): Promise<void> };
  CRON_SECRET?: string;
  CRON_ENABLED_PATHS?: string;
  // Same value as the app Worker's gate secret: the app entrypoint
  // (cloudflare/staging-worker.ts) refuses unauthenticated calls,
  // service-binding calls included, so the consumer presents it.
  // Also gates this Worker's own /health (below).
  STAGING_GATE_SECRET?: string;
}
interface CronMessage {
  path: string;
  scheduledTime: number;
}
interface ScheduledEventLike {
  cron: string;
  scheduledTime: number;
}
interface QueueMessageLike {
  body: CronMessage;
  ack(): void;
  retry(): void;
}
interface MessageBatchLike {
  messages: QueueMessageLike[];
}

/** Cron expression (UTC, from vercel.json) -> app path. Keys must
 *  match wrangler.cron.jsonc triggers exactly, because lookup is by
 *  the fired expression string: Sunday jobs are SUN there
 *  (Cloudflare rejects numeric day-of-week 0), so they are SUN
 *  here too, not vercel.json's 0. */
export const CRON_MAP: Record<string, string> = {
  "22 16 * * *": "/api/cron/intel",
  "22 17 * * *": "/api/cron/quality",
  "30 * * * *": "/api/cron/ops-resolve",
  "22 22 * * *": "/api/cron/watchlist",
  "22 23 * * *": "/api/cron/trial-reminders",
  "2 20 * * *": "/api/cron/refresh/ticketmaster",
  "4 20 * * *": "/api/cron/refresh/frontier",
  "6 20 * * *": "/api/cron/refresh/city-of-sydney",
  "8 20 * * *": "/api/cron/refresh/humanitix",
  "10 20 * * *": "/api/cron/refresh/moshtix",
  "12 20 * * *": "/api/cron/refresh/oztix",
  "14 20 * * *": "/api/cron/refresh/ticketek",
  "16 20 * * *": "/api/cron/refresh/eventbrite",
  "18 20 * * *": "/api/cron/refresh/popular-regulars",
  "20 20 * * *": "/api/cron/refresh/brisbane",
  "23 20 * * *": "/api/cron/refresh/finalize",
  "25 20 * * *": "/api/cron/refresh/local-import",
  "29 20 * * *": "/api/cron/refresh/totals-warm",
  "31 20 * * *": "/api/cron/price-enrich",
  "22 21 * * *": "/api/cron/digest",
  "22 21 * * SUN": "/api/cron/promoter-reports",
  "31 17 1 * *": "/api/cron/venue-monthly",
  "24 * * * *": "/api/cron/owner-alerts",
  "0 22 * * SUN": "/api/cron/ops-digest",
  "31 * * * *": "/api/cron/synthetic",
  "22 * * * *": "/api/cron/sponsorships",
};

function enabledPaths(env: CronEnv): Set<string> {
  return new Set(
    (env.CRON_ENABLED_PATHS ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
  );
}

/** Constant-time comparison; lengths are not secret here. Mirrors
 *  cloudflare/staging-worker.ts — keep the two in step. */
function secretEquals(candidate: string, secret: string): boolean {
  if (candidate.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < candidate.length; i++) {
    diff |= candidate.charCodeAt(i) ^ secret.charCodeAt(i);
  }
  return diff === 0;
}

function gateAuthenticated(request: Request, secret: string): boolean {
  const headerSecret = request.headers.get("x-staging-gate");
  if (headerSecret !== null && secretEquals(headerSecret, secret)) return true;
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Basic ")) return false;
  let decoded: string;
  try {
    decoded = atob(authorization.slice("Basic ".length));
  } catch {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  return (
    decoded.slice(0, separator) === "staging" &&
    secretEquals(decoded.slice(separator + 1), secret)
  );
}

const worker = {
  async scheduled(event: ScheduledEventLike, env: CronEnv): Promise<void> {
    const path = CRON_MAP[event.cron];
    if (!path) {
      console.error(`[staging-cron] unknown cron expression: ${event.cron}`);
      return;
    }
    if (!enabledPaths(env).has(path)) {
      // Staging default for all 26 jobs. Deliberately a log line, not
      // a call: no production data, no email, no ingest from staging.
      console.log(`[staging-cron] disabled, no-op: ${path} (${event.cron})`);
      return;
    }
    await env.CRON_QUEUE.send({ path, scheduledTime: event.scheduledTime });
    console.log(`[staging-cron] enqueued: ${path} (${event.cron})`);
  },

  async queue(batch: MessageBatchLike, env: CronEnv): Promise<void> {
    for (const message of batch.messages) {
      const { path } = message.body;
      // Defence in depth: re-check the allowlist at consume time so
      // clearing CRON_ENABLED_PATHS stops already-queued work too.
      if (!enabledPaths(env).has(path)) {
        console.log(`[staging-cron] disabled at consume, dropping: ${path}`);
        message.ack();
        continue;
      }
      if (!env.CRON_SECRET) {
        console.error(`[staging-cron] CRON_SECRET not set, dropping: ${path}`);
        message.ack();
        continue;
      }
      try {
        // Service-binding fetch: the hostname is a placeholder the
        // binding intercepts; it never leaves Cloudflare. Plain path,
        // no query string — never ?force=1 (48-hour gate, see header).
        const res = await env.APP.fetch(`https://vibepeep-staging.internal${path}`, {
          method: "GET",
          headers: {
            authorization: `Bearer ${env.CRON_SECRET}`,
            ...(env.STAGING_GATE_SECRET
              ? { "x-staging-gate": env.STAGING_GATE_SECRET }
              : {}),
            "user-agent": "vibepeep-staging-cron/1.0",
          },
        });
        console.log(`[staging-cron] ${path} -> ${res.status}`);
        // 5xx: retry via the queue (bounded by max_retries + DLQ in
        // wrangler.cron.jsonc). 4xx is a config/auth fault retrying
        // cannot fix — ack and surface it in logs instead.
        if (res.status >= 500) message.retry();
        else message.ack();
      } catch (err) {
        console.error(`[staging-cron] ${path} fetch failed`, err);
        message.retry();
      }
    }
  },

  // Health only. There is deliberately NO manual-trigger HTTP door:
  // an unauthenticated (or weakly authenticated) trigger endpoint on
  // a public workers.dev hostname would be a new attack surface the
  // Vercel setup does not have.
  //
  // /health itself is gated (RED review L1): it names the enabled
  // job paths, which is operational detail a public hostname must
  // not hand out. Same credential as the app gate — x-staging-gate
  // header or HTTP Basic (user "staging") — and fail-closed: no
  // STAGING_GATE_SECRET set means 503, never an open health page.
  // Every response carries X-Robots-Tag: noindex, nofollow.
  async fetch(request: Request, env: CronEnv): Promise<Response> {
    const url = new URL(request.url);
    const noindex = { "x-robots-tag": "noindex, nofollow" };
    if (url.pathname !== "/health") {
      return new Response("not found", { status: 404, headers: noindex });
    }
    const secret = env.STAGING_GATE_SECRET;
    if (!secret || secret.length < 16) {
      return new Response("staging gate not configured", {
        status: 503,
        headers: noindex,
      });
    }
    if (!gateAuthenticated(request, secret)) {
      return new Response("authentication required", {
        status: 401,
        headers: {
          ...noindex,
          "www-authenticate": 'Basic realm="vibepeep-staging"',
        },
      });
    }
    return Response.json(
      {
        ok: true,
        worker: "vibepeep-staging-cron",
        jobs: Object.keys(CRON_MAP).length,
        enabled: [...enabledPaths(env)],
      },
      { headers: noindex },
    );
  },
};

export default worker;
