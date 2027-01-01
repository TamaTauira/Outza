const path = require('path');
const { CANONICAL_SITE_URL, LEGACY_SITE_HOSTS } = require('./lib/canonical-host');
const { contentSecurityPolicy } = require('./lib/content-security');

/** @type {import('next').NextConfig & Record<string, unknown>} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  output: /** @type {'standalone' | 'export' | undefined} */ (process.env.NEXT_OUTPUT_MODE),
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  // Cloudflare Phase 1: OpenNext needs the standalone output rooted
  // at the app directory. Gated on CF_BUILD so the Vercel build keeps
  // the exact tracing root it has today.
  outputFileTracingRoot: process.env.CF_BUILD === '1'
    ? __dirname
    : process.env.NEXT_OUTPUT_MODE ? path.join(__dirname, '../') : '/',
  // Cloudflare Phase 1: sharp is a native binary and cannot bundle
  // for Workers (it reaches the middleware bundle via the proxy ->
  // event-redirect-server chain). CF builds alias it to a throwing
  // stub; callers degrade to source images. Removal plan:
  // docs/cloudflare-images.md. Vercel never sets CF_BUILD.
  ...(process.env.CF_BUILD === '1'
    ? { turbopack: { resolveAlias: { sharp: './lib/sharp-stub.cjs' } } }
    : {}),
  typescript: {
    ignoreBuildErrors: true,
  },
  serverExternalPackages: ['nodemailer'],
  images: {
    // Cloudflare Phase 1: no /_next/image optimizer on Workers.
    // Stored R2 derivatives (480/960/1440) are served direct; other
    // next/image surfaces serve the original, explicitly. See
    // docs/cloudflare-images.md. False (the default) on Vercel.
    unoptimized: process.env.CF_BUILD === '1',
    minimumCacheTTL: 2678400,
    formats: ['image/avif', 'image/webp'],
    // Option A ladder trim (1 Jan 2027 image audit): picks round
    // UP to the next width, so no surface receives fewer pixels
    // than before; q85 was unused (every surface sets q75).
    qualities: [75],
    deviceSizes: [480, 750, 960, 1200, 1600, 2560],
    imageSizes: [64, 128, 256, 384],
    remotePatterns: [
      { protocol: 'https', hostname: 'images.humanitix.com' },
      { protocol: 'https', hostname: 's1.ticketm.net' },
      { protocol: 'https', hostname: 'cdn.evbuc.com' },
      { protocol: 'https', hostname: 'img.evbuc.com' },
      { protocol: 'https', hostname: 'res.cloudinary.com' },
      { protocol: 'https', hostname: 'static.moshtix.com.au' },
      { protocol: 'https', hostname: 'static1.squarespace.com' },
      { protocol: 'https', hostname: 'images.squarespace-cdn.com' },
      { protocol: 'https', hostname: 'static.wixstatic.com' },
      { protocol: 'https', hostname: 'framerusercontent.com' },
      { protocol: 'https', hostname: 'img1.wsimg.com' },
      { protocol: 'https', hostname: 'assets.oztix.com.au' },
      { protocol: 'https', hostname: 'whatson.cityofsydney.nsw.gov.au' },
      { protocol: 'https', hostname: '**.amazonaws.com' },
      { protocol: 'https', hostname: '**.r2.dev' },
    ],
  },
  // 308 the legacy production alias onto the canonical host. Vercel serves this
  // same deployment on outza-sepia.vercel.app (that name is
  // VERCEL_PROJECT_PRODUCTION_URL). Prefer the same 308 in the Vercel project
  // (Settings → Domains → outza-sepia.vercel.app → redirect to
  // https://outza-outza.vercel.app) so the alias never reaches the app. This
  // rule covers the alias when that domain redirect is not set. Preview and
  // git hostnames are left alone.
  async redirects() {
    const local = [
      { source: '/watchlist', destination: '/account', statusCode: 308 },
      // The map is an in-page mode of Discover now: /map permanently
      // redirects to the hand-off, and HomeClient engages the map mode
      // from ?view=map and cleans the parameter off the URL. The old
      // /map page (and its canonical) is gone with the route.
      { source: '/map', destination: '/?view=map', statusCode: 308 },
      { source: '/outings', destination: '/', statusCode: 308 },
      { source: '/outings/:slug', destination: '/', statusCode: 308 },
      // Dead routes found by the readiness audit (E2E-58, PRO-16, E2E-24):
      // these paths never had pages, so alias them to the live equivalents
      // instead of 404ing anyone who follows or types them.
      { source: '/explore', destination: '/', statusCode: 308 },
      { source: '/promote', destination: '/promoters', statusCode: 308 },
      { source: '/signin', destination: '/login', statusCode: 308 },
      // /join is the word people type and share for the signup page; it
      // never had a route, so it 404'd (audit v2 N4). Permanent alias to
      // /signup, which reads ?next / ?email / ?city — Next carries the
      // query string through the redirect, so those keep working.
      { source: '/join', destination: '/signup', statusCode: 308 },
      { source: '/community', destination: '/local', statusCode: 301 },
      { source: '/community/submit', destination: '/local?tab=submit', statusCode: 301 },
      { source: '/community/verify', destination: '/local/verify', statusCode: 301 },
      { source: '/community/manage/:token', destination: '/local/manage/:token', statusCode: 301 },
      { source: '/community/poster/:id', destination: '/local/poster/:id', statusCode: 301 },
      { source: '/community/:section/:city/:place/:when', destination: '/local/in/:section/:city/:place/:when', statusCode: 301 },
      { source: '/community/:section/:city/:place', destination: '/local/in/:section/:city/:place', statusCode: 301 },
      { source: '/community/:section/:city', destination: '/local/in/:section/:city', statusCode: 301 },
      { source: '/community/:section', destination: '/local/in/:section', statusCode: 301 },
    ]
    return [...local, ...LEGACY_SITE_HOSTS.flatMap((host) => [
      {
        source: '/',
        has: [{ type: /** @type {const} */ ('host'), value: host }],
        destination: `${CANONICAL_SITE_URL}/`,
        permanent: true,
      },
      {
        source: '/:path*',
        has: [{ type: /** @type {const} */ ('host'), value: host }],
        destination: `${CANONICAL_SITE_URL}/:path*`,
        permanent: true,
      },
    ])];
  },
  async headers() {
    const isProd = process.env.NODE_ENV === 'production';
    const csp = contentSecurityPolicy(process.env.NODE_ENV, process.env.VERCEL_ENV);
    const security = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self), payment=(self)' },
      { key: 'Content-Security-Policy', value: csp },
    ];
    if (isProd) security.push({ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' });
    const noindex = { key: 'X-Robots-Tag', value: 'noindex, nofollow' };
    const privatePaths = [
      '/admin', '/admin/:path*',
      '/api', '/api/:path*',
      '/account', '/account/:path*',
      '/login', '/signup',
      '/promoter', '/promoter/:path*',
      '/itinerary', '/itinerary/:path*',
      '/unsubscribe',
      '/saved',
    ];
    // Cloudflare Phase 1 (RED H1): a CF_BUILD is the staging
    // Worker, which will hold a clone of production data behind
    // the access gate. It must never be indexable at ANY path —
    // including sitemap/robots, which production marks index.
    // Vercel never sets CF_BUILD, so production headers are
    // unchanged. The gate wrapper (cloudflare/staging-worker.ts)
    // stamps the same header on every Worker response; this is
    // the Next-layer belt to that braces.
    const cfStaging = process.env.CF_BUILD === '1';
    const indexTag = cfStaging ? noindex : { key: 'X-Robots-Tag', value: 'index, follow' };
    const rules = [
      ...privatePaths.map((source) => ({ source, headers: [noindex] })),
      { source: '/:path*', headers: cfStaging ? [...security, noindex] : security },
      { source: '/sitemap.xml', headers: [{ key: 'Cache-Control', value: 'public, s-maxage=3600, stale-while-revalidate=86400' }, indexTag] },
      { source: '/sitemaps/:path*', headers: [{ key: 'Cache-Control', value: 'public, s-maxage=3600, stale-while-revalidate=86400' }, indexTag] },
      { source: '/robots.txt', headers: [{ key: 'Cache-Control', value: 'public, s-maxage=3600' }, indexTag] },
      // The service worker script itself must never be HTTP-cached: a stale
      // /sw.js would hold back every worker update (registration also uses
      // updateViaCache: 'none' in lib/pwa.ts, belt and braces).
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }] },
    ];
    if (!isProd) {
      rules.push({ source: '/_next/static/:path*', headers: [{ key: 'Cache-Control', value: 'no-store, must-revalidate' }] });
    }
    return rules;
  },
  // Next's built-in dev allow-list covers `localhost` but not the IP. Browser checks
  // on this machine use 127.0.0.1.
  allowedDevOrigins: ['127.0.0.1'],
};

const fs = require('fs');
const userConfigPath = path.join(__dirname, 'next.config.user.json');
/** @type {Record<string, string>} */
const userConfigAllowedKeys = { skipTrailingSlashRedirect: 'boolean', trailingSlash: 'boolean' };
if (fs.existsSync(userConfigPath)) {
  const userConfig = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
  for (const key of Object.keys(userConfig)) {
    if (typeof userConfig[key] !== userConfigAllowedKeys[key]) {
      throw new Error(`next.config.user.json: unsupported override "${key}". Supported boolean keys: skipTrailingSlashRedirect, trailingSlash.`);
    }
    nextConfig[key] = userConfig[key];
  }
}

module.exports = nextConfig;

