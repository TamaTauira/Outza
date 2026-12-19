import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// F-11 / B-6 (security hardening Phase 2, Job 11): the image optimizer's
// remotePatterns are pinned to the hosts proven present in stored/production
// image data (inventory: security-hardening-phase1/job11-inventory.md — code
// gate in lib/images/source-url-client.ts plus a 1,624-page production crawl).
// Widening this list — a new host, or any new `**.` platform wildcard — must be
// a deliberate, reviewed change, so this test fails on any drift from the
// pinned list. Two wildcards survive deliberately, both for the project's own
// storage (lib/s3.ts): `**.amazonaws.com`, because the fallback public URL is
// <bucket>.s3.<region>.amazonaws.com for an env-named bucket, so no named host
// exists in evidence to tighten it to; and `**.r2.dev`, because the public
// base (S3_PUBLIC_BASE_URL) is env-configured and can move to another
// pub-*.r2.dev host without a code change — lib/s3.test.ts pins the same
// wildcard for exactly that reason.
const PINNED_REMOTE_PATTERNS = [
  'images.humanitix.com',
  's1.ticketm.net',
  'cdn.evbuc.com',
  'img.evbuc.com',
  'res.cloudinary.com',
  'static.moshtix.com.au',
  'static1.squarespace.com',
  'images.squarespace-cdn.com',
  'static.wixstatic.com',
  'framerusercontent.com',
  'img1.wsimg.com',
  'assets.oztix.com.au',
  'whatson.cityofsydney.nsw.gov.au',
  '**.amazonaws.com',
  '**.r2.dev',
]

function remotePatternHostnames(): string[] {
  const config = read('../next.config.js')
  const block = config.slice(config.indexOf('remotePatterns: ['), config.indexOf('],', config.indexOf('remotePatterns: [')))
  assert.ok(block.length > 0, 'remotePatterns block not found in next.config.js')
  return [...block.matchAll(/hostname: '([^']+)'/g)].map((m) => m[1])
}

test('next.config images.remotePatterns matches the pinned F-11 host list exactly', () => {
  assert.deepEqual(remotePatternHostnames(), PINNED_REMOTE_PATTERNS)
})

test('remotePatterns are https-only with no wildcards beyond the two pinned own-storage wildcards', () => {
  const config = read('../next.config.js')
  const block = config.slice(config.indexOf('remotePatterns: ['), config.indexOf('],', config.indexOf('remotePatterns: [')))
  const protocols = [...block.matchAll(/protocol: '([^']+)'/g)].map((m) => m[1])
  assert.ok(protocols.length > 0 && protocols.every((p) => p === 'https'))
  const wildcards = remotePatternHostnames().filter((h) => h.includes('*'))
  assert.deepEqual(wildcards, ['**.amazonaws.com', '**.r2.dev'])
})
