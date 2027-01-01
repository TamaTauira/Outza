/**
 * Types for the OpenNext-generated worker entrypoint
 * (.open-next/worker.js, produced by `opennextjs-cloudflare build`,
 * gitignored). Declared here so `yarn cf:typecheck`
 * (tsconfig.cloudflare.json) passes before any build exists.
 * Only the surface cloudflare/staging-worker.ts uses is declared.
 */
declare module "*/.open-next/worker.js" {
  const handler: {
    fetch(request: Request, env: unknown, ctx: unknown): Promise<Response>;
  };
  export default handler;
  export const DOQueueHandler: new (...args: never[]) => unknown;
  export const DOShardedTagCache: new (...args: never[]) => unknown;
}
