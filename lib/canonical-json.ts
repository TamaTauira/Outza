/**
 * Canonical (key-sorted) JSON stringify (RED 798 M3).
 *
 * UserCollection.events is Prisma `Json` with no @db.Json
 * (prisma/schema.prisma), so Postgres stores it as jsonb and
 * jsonb does not preserve object key order. Comparing a stored
 * events array with a freshly built one via JSON.stringify
 * therefore never matched for non-empty collections: identical
 * retries 409'd and the equal-stamp tie-break compared
 * differently-ordered strings. Every comparison of stored vs
 * incoming JSON goes through this canonical form instead —
 * correct whether the column is json or jsonb.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}
