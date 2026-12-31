import assert from 'node:assert/strict'
import { test } from 'node:test'
import sharp from 'sharp'
import { CANONICAL_SITE_URL } from '../site-url'
import { setSafeFetchLookupForTests } from '../safe-fetch'
import { emailImageSrc, emailImageVersion, renderEmailImage, renderEmailImageWithMeta, sourceForEmail, type ImgSource } from './images'

/**
 * The byte-level gate and the versioned URL are the email path's half of
 * the image-quality fix: a sub-300px input must never be upscaled into an
 * email frame (the web has refused the same source all along), and a
 * corrected image must produce a new URL so caches let go of the old
 * render. Fetch is stubbed with real JPEG bytes at exact sizes.
 */

async function noiseJpeg(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3)
  let x = 123456789
  for (let i = 0; i < raw.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    raw[i] = x % 256
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()
}

function stubFetch(bytes: Buffer): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/jpeg' } })) as typeof fetch
  // The SSRF guard (lib/safe-fetch) resolves the host before fetching, and
  // cdn.example.com does not exist in public DNS — stub resolution to a
  // public address too, or the guard would (correctly) fail closed.
  setSafeFetchLookupForTests(async () => ['93.184.216.34'])
  return () => {
    globalThis.fetch = original
    setSafeFetchLookupForTests(null)
  }
}

const SRC = 'https://cdn.example.com/poster.jpg'

test('the byte gate refuses a 140px input and reports its real width', async () => {
  const restore = stubFetch(await noiseJpeg(140, 140))
  try {
    const rendered = await renderEmailImageWithMeta(SRC, 'hero')
    assert.ok(rendered)
    assert.equal(rendered.body, null)
    assert.equal(rendered.inputWidth, 140)
    assert.equal(rendered.inputHeight, 140)
    // The body-only wrapper agrees: a refused input is no render.
    assert.equal(await renderEmailImage(SRC, 'hero'), null)
  } finally {
    restore()
  }
})

test('a 600px input renders at the hero frame and reports its width', async () => {
  const restore = stubFetch(await noiseJpeg(600, 600))
  try {
    const rendered = await renderEmailImageWithMeta(SRC, 'hero')
    assert.ok(rendered)
    assert.ok(rendered.body)
    assert.equal(rendered.inputWidth, 600)
    assert.equal(rendered.inputHeight, 600)
    const meta = await sharp(rendered.body).metadata()
    assert.equal(meta.width, 1200)
    assert.equal(meta.height, 675)
  } finally {
    restore()
  }
})

const base: ImgSource = { id: 'ev1', category: 'Music', imageUrl: 'https://cdn.example.com/x.jpg', imageAsset: null }

test('the email image URL carries the manifest hash as its version', () => {
  const ev: ImgSource = {
    ...base,
    imageWidth: 600,
    imageDisplay: { v: 1, hash: 'abc123hash', base: 'https://cdn.example.com/d/abc123hash', widths: [480, 600] },
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  }
  assert.equal(emailImageVersion(ev), 'r3.abc123hash')
  assert.equal(emailImageSrc(ev, 'hero'), `${CANONICAL_SITE_URL}/api/nl/img?e=ev1&k=hero&v=r3.abc123hash`)
})

test('the version falls back to the stored width, then the update stamp, then the render version alone', () => {
  assert.equal(emailImageVersion({ ...base, imageWidth: 140 }), 'r3.w140')
  assert.equal(
    emailImageSrc({ ...base, imageWidth: 140 }, 'thumb'),
    `${CANONICAL_SITE_URL}/api/nl/img?e=ev1&k=thumb&v=r3.w140`,
  )
  const stamped: ImgSource = { ...base, updatedAt: new Date('2026-12-01T00:00:00.000Z') }
  assert.equal(emailImageVersion(stamped), `r3.u${new Date('2026-12-01T00:00:00.000Z').getTime()}`)
  // No stored signal at all still versions: the render version alone
  // separates these URLs from every pre-versioning send.
  assert.equal(emailImageVersion(base), 'r3')
  assert.equal(emailImageSrc(base, 'hero'), `${CANONICAL_SITE_URL}/api/nl/img?e=ev1&k=hero&v=r3`)
})

test('the gate boundary: a 300px long edge renders, a 299px one is refused', async () => {
  const ok = stubFetch(await noiseJpeg(300, 200))
  try {
    const rendered = await renderEmailImageWithMeta(SRC, 'thumb')
    assert.ok(rendered?.body)
    assert.equal(rendered.inputWidth, 300)
  } finally {
    ok()
  }
  const no = stubFetch(await noiseJpeg(299, 200))
  try {
    const rendered = await renderEmailImageWithMeta(SRC, 'thumb')
    assert.ok(rendered)
    assert.equal(rendered.body, null)
    assert.equal(rendered.inputWidth, 299)
  } finally {
    no()
  }
})

test('email image: asset-only and whitespace rows get the placeholder, never the image door', () => {
  const assetOnly = { id: 'ev1', category: 'Music', imageUrl: null, imageAsset: { sourceUrl: 'https://img.example/p.jpg', status: 'OK' } } as ImgSource
  assert.ok(!emailImageSrc(assetOnly, 'thumb').includes('/api/nl/img'), 'asset-only does not point at the door')
  assert.equal(sourceForEmail(assetOnly), null, 'asset source never resurrects an absent picture')
  const whitespace = { ...assetOnly, imageUrl: '   ' } as ImgSource
  assert.ok(!emailImageSrc(whitespace, 'hero').includes('/api/nl/img'), 'whitespace image is absent')
  assert.equal(sourceForEmail(whitespace), null)
  const imaged = { ...assetOnly, imageUrl: 'https://img.example/p.jpg' } as ImgSource
  assert.ok(emailImageSrc(imaged, 'thumb').includes('/api/nl/img?e=ev1'), 'imaged row uses the door')
})
