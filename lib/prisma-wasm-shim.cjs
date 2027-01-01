/**
 * Cloudflare Phase 1 — Prisma WASM query-compiler shim (CF_BUILD only).
 *
 * The Rust-free generated Prisma client (lib/generated/prisma) loads
 * its query compiler with `import("./query_compiler_bg.wasm?module")`
 * and expects the default export to be a compiled WebAssembly.Module
 * it can instantiate itself. Webpack's asyncWebAssembly handling
 * cannot deliver that through the OpenNext bundle: the .wasm asset
 * is not carried into the Worker, so the module arrived undefined
 * at runtime on staging.
 *
 * Instead, the Worker entrypoint (cloudflare/staging-worker.ts via
 * cloudflare/prisma-wasm-setup.ts) imports the .wasm file directly —
 * wrangler's CompiledWasm rule turns that import into a
 * WebAssembly.Module — and parks it on
 * globalThis.__VIBEPEEP_PRISMA_WASM__ before the OpenNext handler
 * loads. next.config.js (CF_BUILD=1, webpack) replaces every
 * query_compiler_bg.wasm request with this shim, which hands the
 * parked module back to the generated client.
 *
 * Vercel never sets CF_BUILD, never applies the replacement, and
 * keeps the native-engine client; this file is not imported there.
 */
const wasmModule = globalThis.__VIBEPEEP_PRISMA_WASM__;
module.exports = wasmModule;
try {
  Object.defineProperty(module.exports, 'default', { value: wasmModule });
} catch {
  // module.exports may be the (frozen) WebAssembly.Module itself;
  // webpack interop falls back to module.exports when the define
  // is refused. Proven on staging 2 Jan 2027 (health 200, real data).
}
