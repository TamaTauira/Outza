/** Business identity from the environment. Missing values render as nothing. */

function clean(name: string): string | null {
  const value = process.env[name]?.trim()
  return value || null
}

export function legalEntity(): string | null {
  return clean('LEGAL_ENTITY')
}

/**
 * The seller name a tax invoice (and any other legal-identity surface)
 * shows in its From block. Mirrors the entity logic in
 * lib/email-brand.ts emailSenderLine: a configured LEGAL_ENTITY is the
 * seller, except a value naming the internal codename, which must
 * never appear publicly and falls back to the brand. With no entity
 * configured this is exactly 'VibePeep', so the invoice renders
 * byte-identically to before until the operator identity is set.
 */
export function sellerName(): string {
  const entity = legalEntity()
  return entity && !/outza/i.test(entity) ? entity : 'VibePeep'
}

export function businessAbn(): string | null {
  return clean('BUSINESS_ABN') || clean('ABN')
}

export function supportEmail(): string | null {
  const value = clean('SUPPORT_EMAIL')
  return value && value.includes('@') ? value : null
}
