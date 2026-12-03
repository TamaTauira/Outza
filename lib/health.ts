/**
 * Database probe behind /api/health. The query itself stays in the route;
 * this wrapper only turns its outcome into a boolean, so the health
 * response can carry a status word and nothing else — never the error,
 * which can contain connection detail. It never throws: a failed probe is
 * the answer, not an exception (an uncaught throw would also email the
 * owner via onRequestError on every health check while the database is
 * down).
 */
export async function probeDatabase(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run()
    return true
  } catch {
    return false
  }
}
