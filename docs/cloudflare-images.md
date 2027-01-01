# Cloudflare Phase 1 — images (staging)

## Decision: R2-direct derivatives, no Cloudflare Images binding

VibePeep already stores display derivatives in R2: the pipeline in
`lib/images/pipeline.ts` builds 480/960/1440-wide variants
(`lib/images/display-spec.ts`, never upscaled) and records them in
each event's `imageDisplay` manifest; card/rail surfaces serve those
URLs directly. That is the R2-direct path, it costs ~US$0 on
Cloudflare, and it is unchanged by this branch.

What changes on Workers is everything that is *not* a stored
derivative:

- **`/_next/image` optimizer: off.** Next's optimizer needs sharp;
  sharp cannot run on Workers. The spike proved the failure mode is
  silent: `/_next/image?...&w=256` returned the original
  711,393-byte PNG byte-identical. Phase 1 makes it explicit —
  `next.config.js` sets `images.unoptimized: true` when
  `CF_BUILD=1` (Vercel unaffected), so the 7 files using
  `next/image` serve originals by design instead of by accident.
  The December Vercel image-optimisation line (US$54.34) does not
  reappear; the cost is heavier originals on those surfaces until
  they are moved onto stored derivatives or an Images binding.
- **Derivative generation: off-Worker.** `loadSharp()` in
  `lib/images/pipeline.ts` already degrades to source images when
  sharp is unavailable. On staging, new/changed artwork simply
  stays `pending` in the manifest until the pipeline runs somewhere
  sharp exists (Vercel today). Do not enable the quality/image cron
  on staging expecting derivatives to appear.
- **Upload routes:** `app/api/local/image/route.ts` and
  `app/api/promoter/events/image/route.ts` import sharp directly.
  Under the CF build they receive the throwing stub
  (`lib/sharp-stub.cjs`). **Uploads are OFF on staging until that
  degradation is proven** (RED M3 pre-enable gate): do not set
  `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` on the staging
  Worker and do not accept or test uploads there until a
  dedicated leg verifies, with real files against a staging
  bucket, that both routes degrade cleanly (no 500s, no partial
  writes, manifest left `pending`). NOT TESTED in Phase 1 leg A.

## The sharp stub and its removal

`lib/sharp-stub.cjs` exists because sharp reaches the middleware
bundle (proxy → event-redirect-server chain, per spike leg 1:
wrangler bundling fails resolving sharp's internal modules) and is
imported by the routes above. `next.config.js` aliases `sharp` to
the stub only when `CF_BUILD=1`; the Vercel build always gets real
sharp.

Removal plan, in order:
1. Move the two upload routes' resize/validate step off sharp
   (store original to R2, mark manifest `pending`, let the existing
   pipeline build derivatives) — or, only if a real gap is proven,
   adopt the Cloudflare Images binding for transform-on-upload
   (5,000 unique transforms/month free, then US$0.50/1,000; the
   binding line is pre-written as a comment in `wrangler.jsonc`).
2. Confirm no Worker-reachable module imports sharp
   (`grep -rn "from 'sharp'" app lib components` — tests may keep
   it; they do not ship).
3. Delete `lib/sharp-stub.cjs` and the `resolveAlias` block in
   `next.config.js` in the same change, then re-run the OpenNext
   build + wrangler dry-run bundle check.

## What would change the decision

Cloudflare Images becomes worth it only if a surface that cannot
use stored derivatives (arbitrary remote artwork at arbitrary
widths) proves to be a real bandwidth/quality problem measured on
staging — not by default. Image quality at rendered size is a
launch gate; any transform path must be compared against the
current derivatives at rendered size before adoption.
