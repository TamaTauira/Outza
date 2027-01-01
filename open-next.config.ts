import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";
import doShardedTagCache from "@opennextjs/cloudflare/overrides/tag-cache/do-sharded-tag-cache";

/**
 * Cloudflare Phase 1 (staging) — OpenNext adapter config.
 * Branch-only wiring: Vercel never reads this file.
 *
 * - Incremental (ISR) cache in R2: binding NEXT_INC_CACHE_R2_BUCKET
 *   (bucket vibepeep-staging-cache, see wrangler.jsonc). Without this
 *   OpenNext silently serves MISS-every-time.
 * - Revalidation queue on a Durable Object: binding
 *   NEXT_CACHE_DO_QUEUE, class DOQueueHandler.
 * - Tag cache on sharded Durable Objects: binding
 *   NEXT_TAG_CACHE_DO_SHARDED, class DOShardedTagCache. Required for
 *   revalidateTag/revalidatePath to take effect across isolates
 *   (lib/seo-server.ts and friends call revalidateTag).
 *
 * Proven locally in the 1 Jan 2027 spike (R2 cache + DO queue;
 * tag cache added in Phase 1, exercised only if a revalidation
 * actually fires — see docs/cloudflare-phase1-runbook.md NOT TESTED).
 *
 * buildCommand (Prisma adapter leg, 2 Jan 2027): CF builds run
 * webpack, not Turbopack. The Rust-free generated Prisma client
 * (114 models, ~11 MB of TypeScript) OOM-killed Turbopack twice
 * on the 6 GiB build VM; the webpack build completes, with the
 * alias/transpile/WASM handling in next.config.js (CF_BUILD=1).
 * Vercel's `next build` is untouched. Revisit if the build
 * machine grows or Turbopack's memory profile improves — the
 * Turbopack alias stays in next.config.js for that day.
 */
export default {
  ...defineCloudflareConfig({
    incrementalCache: r2IncrementalCache,
    queue: doQueue,
    tagCache: doShardedTagCache(),
  }),
  buildCommand: "./node_modules/.bin/next build --webpack",
};
