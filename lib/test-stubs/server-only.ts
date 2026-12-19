/**
 * Test-only stand-in for the `server-only` package.
 *
 * The real package throws when imported outside a React Server
 * environment, which is exactly the guard the production build needs.
 * The unit tests, however, import the marked server modules directly
 * under tsx (a plain Node environment), so tsconfig.test.json maps
 * `server-only` to this no-op for the test run only. Production builds
 * keep using tsconfig.json and the real package — the guard is intact.
 */
export {}
