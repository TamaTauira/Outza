/**
 * Cloudflare Phase 1 — STAGING cron Worker (vibepeep-staging-cron).
 *
 * Replaces Vercel Cron for the 26 schedules in vercel.json when (and
 * only when) the app runs on Cloudflare. Full mapping table and the
 * reasoning per job: docs/cloudflare-cron-mapping.md.
 *
 * SAFETY POSTURE (staging): every job is DISABLED by default. A cron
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

/** Cron expression (UTC, verbatim from vercel.json) -> app path. */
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
  "22 21 * * 0": "/api/cron/promoter-reports",
  "31 17 1 * *": "/api/cron/venue-monthly",
  "24 * * * *": "/api/cron/owner-alerts",
  "0 22 * * 0": "/api/cron/ops-digest",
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
  async fetch(request: Request, env: CronEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        worker: "vibepeep-staging-cron",
        jobs: Object.keys(CRON_MAP).length,
        enabled: [...enabledPaths(env)],
      });
    }
    return new Response("not found", { status: 404 });
  },
};

export default worker;
