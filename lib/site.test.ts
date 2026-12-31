import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { legalEntity, sellerName } from './site'

function withEntity(value: string | undefined, run: () => void) {
  const previous = process.env.LEGAL_ENTITY
  if (value === undefined) delete process.env.LEGAL_ENTITY
  else process.env.LEGAL_ENTITY = value
  try {
    run()
  } finally {
    if (previous === undefined) delete process.env.LEGAL_ENTITY
    else process.env.LEGAL_ENTITY = previous
  }
}

test('sellerName is the brand while no legal entity is configured (invoice unchanged)', () => {
  withEntity(undefined, () => {
    assert.equal(legalEntity(), null)
    assert.equal(sellerName(), 'VibePeep')
  })
  withEntity('   ', () => assert.equal(sellerName(), 'VibePeep'))
})

test('sellerName is the configured legal entity once one is set', () => {
  withEntity('Example Holdings Pty Ltd', () => assert.equal(sellerName(), 'Example Holdings Pty Ltd'))
  withEntity('  Example Holdings Pty Ltd  ', () => assert.equal(sellerName(), 'Example Holdings Pty Ltd'))
})

test('sellerName never surfaces the internal codename (brand guard, as in emailSenderLine)', () => {
  withEntity('Outza Pty Ltd', () => assert.equal(sellerName(), 'VibePeep'))
  withEntity('OUTZA', () => assert.equal(sellerName(), 'VibePeep'))
})

test('wiring pin: the invoice From block renders sellerName(), not a hard-coded brand', () => {
  const source = readFileSync(new URL('../app/promoter/invoice/[id]/page.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes('sellerName()'), 'invoice page must call sellerName()')
  assert.ok(source.includes('{fromName}'), 'invoice From block must render the seller name')
  assert.ok(!source.includes('<p className="font-semibold mt-1">VibePeep</p>'), 'hard-coded From brand must be gone')
})
