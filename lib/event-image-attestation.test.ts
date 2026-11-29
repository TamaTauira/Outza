import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { imageRightsGate, isEventImageUpload, IMAGE_RIGHTS_SERVER_ERROR } from './image-rights'

// Promoter event image uploads carry the same rights attestation as Local
// listings, on both sides of the wire — the full Local pattern:
//  - Client (app/local/community-submit-form.tsx): the checkbox "I took this
//    photo or I have permission to publish it." appears once a photo is
//    attached, and submit is blocked with "Confirm you can publish this
//    photo, or remove it." until it is ticked.
//  - Server (parseCommunity, lib/community-shared.ts): any write carrying an
//    image with imageRights !== true is rejected with "Confirm you can use
//    that photo, or remove it." The answer is enforced, never stored —
//    prisma/schema.prisma has no rights field.
// The promoter mirror: EventImageAttestation in event-image-field.tsx
// carries the client wording; each form (create in promoter-client.tsx,
// edit in edit-event-panel.tsx) asks for the attestation while the image
// field holds an upload URL — the gate keys on the upload's own URL shape,
// so retyping or pasting the URL cannot disarm it — and blocks submit the
// same way; both forms send imageRights; and parsePromoterListing enforces
// imageRightsGate for a newly attached upload. A pasted link is not an
// upload and is never gated, and an image the listing already has is not
// re-gated on an ordinary edit.

const localForm = readFileSync(new URL('../app/local/community-submit-form.tsx', import.meta.url), 'utf8')
const localParse = readFileSync(new URL('./community-shared.ts', import.meta.url), 'utf8')
const field = readFileSync(new URL('../app/promoter/event-image-field.tsx', import.meta.url), 'utf8')
const create = readFileSync(new URL('../app/promoter/promoter-client.tsx', import.meta.url), 'utf8')
const edit = readFileSync(new URL('../app/promoter/edit-event-panel.tsx', import.meta.url), 'utf8')
const listing = readFileSync(new URL('./promoter-listing.ts', import.meta.url), 'utf8')
const idRoute = readFileSync(new URL('../app/api/promoter/events/[id]/route.ts', import.meta.url), 'utf8')
const uploadRoute = readFileSync(new URL('../app/api/promoter/events/image/route.ts', import.meta.url), 'utf8')

const WORDING = 'I took this photo or I have permission to publish it.'
const CLIENT_ERROR = 'Confirm you can publish this photo, or remove it.'
const UPLOAD = 'https://vibepeep.s3.us-west-2.amazonaws.com/app/public/event-images/0123456789abcdef0123456789abcdef01234567.webp'
const UPLOAD_2 = 'https://vibepeep.s3.us-west-2.amazonaws.com/app/public/event-images/89abcdef0123456789abcdef0123456789abcdef.webp'
const LINK = 'https://images.example.com/posters/opening-night.jpg'

test('Local still carries the attestation this mirror copies', () => {
  assert.ok(localForm.includes(WORDING), 'Local checkbox wording changed — update the promoter mirror too')
  assert.ok(localForm.includes(CLIENT_ERROR), 'Local client error changed — update the promoter mirror too')
  assert.ok(localForm.includes('imageUrl && !f.imageRights'), 'Local no longer gates submit on the attestation')
  assert.ok(localParse.includes('body.imageRights !== true'), 'Local no longer enforces the attestation server-side')
  assert.ok(localParse.includes(IMAGE_RIGHTS_SERVER_ERROR), 'Local server error changed — update IMAGE_RIGHTS_SERVER_ERROR too')
})

test('isEventImageUpload recognises only the upload pipeline’s URLs', () => {
  assert.equal(isEventImageUpload(UPLOAD), true)
  // Any folder prefix / public base still ends in the pipeline’s shape.
  assert.equal(isEventImageUpload('https://cdn.vibepeep.example/public/event-images/0123456789abcdef0123456789abcdef01234567.webp'), true)
  // Lookalikes an organiser might paste as a link are not uploads.
  assert.equal(isEventImageUpload('https://cdn.example.com/media/event-images/hero.webp'), false)
  assert.equal(isEventImageUpload('https://cdn.example.com/app/public/event-images/poster.png'), false)
  assert.equal(isEventImageUpload(LINK), false)
  assert.equal(isEventImageUpload('not a url'), false)
})

test('the upload pipeline still names files the way the matcher expects', () => {
  assert.ok(uploadRoute.includes("event-images/${createHash('sha1')"), 'upload route no longer stores under event-images/<sha1> — revisit isEventImageUpload')
  assert.ok(uploadRoute.includes("digest('hex')}.webp"), 'upload route no longer writes .webp — revisit isEventImageUpload')
})

test('the gate: a new upload needs the attestation, nothing else does', () => {
  assert.equal(imageRightsGate({ imageUrl: UPLOAD, imageRights: true }), null)
  assert.equal(imageRightsGate({ imageUrl: UPLOAD, imageRights: false }), IMAGE_RIGHTS_SERVER_ERROR)
  assert.equal(imageRightsGate({ imageUrl: UPLOAD, imageRights: undefined }), IMAGE_RIGHTS_SERVER_ERROR)
  assert.equal(imageRightsGate({ imageUrl: UPLOAD, imageRights: 'true' }), IMAGE_RIGHTS_SERVER_ERROR)
  assert.equal(imageRightsGate({ imageUrl: LINK, imageRights: false }), null)
  assert.equal(imageRightsGate({ imageUrl: null, imageRights: false }), null)
  // An ordinary edit that leaves the image alone is not re-gated…
  assert.equal(imageRightsGate({ imageUrl: UPLOAD, imageRights: false, currentImageUrl: UPLOAD }), null)
  // …but swapping in a different upload is a new attachment.
  assert.equal(imageRightsGate({ imageUrl: UPLOAD_2, imageRights: false, currentImageUrl: UPLOAD }), IMAGE_RIGHTS_SERVER_ERROR)
  assert.equal(imageRightsGate({ imageUrl: UPLOAD_2, imageRights: true, currentImageUrl: UPLOAD }), null)
})

test('the shared component carries Local’s wording and client error verbatim', () => {
  assert.ok(field.includes('export function EventImageAttestation'), 'EventImageAttestation must stay exported from event-image-field')
  assert.ok(field.includes(WORDING), 'the attestation checkbox must keep Local’s exact wording')
  assert.ok(field.includes(`export const IMAGE_RIGHTS_ERROR = '${CLIENT_ERROR}'`), 'IMAGE_RIGHTS_ERROR must keep Local’s exact client error')
})

test('parsePromoterListing enforces the gate, with the stored image passed on edit', () => {
  assert.ok(listing.includes('imageRightsGate({ imageUrl, imageRights: b.imageRights, currentImageUrl: opts.currentImageUrl ?? null })'), 'the parse must run the rights gate on the parsed image')
  assert.ok(idRoute.includes('{ currentImageUrl: ev.imageUrl }'), 'the edit route must pass the stored image so unchanged images are not re-gated')
})

for (const [name, source, condition] of [
  ['create form', create, 'const uploadedImageAttached = !!imageUrlNow && (imageUrlNow === uploadedImageUrl || isEventImageUpload(imageUrlNow))'],
  ['edit form', edit, "const uploadedImageAttached = !!imageUrlNow && imageUrlNow !== (event.imageUrl ?? '') && (imageUrlNow === uploadedImageUrl || isEventImageUpload(imageUrlNow))"],
] as const) {
  test(`the ${name} asks for the attestation and sends it`, () => {
    assert.ok(source.includes('EventImageAttestation, IMAGE_RIGHTS_ERROR'), `${name} must import the attestation pieces`)
    assert.ok(source.includes("from '@/lib/image-rights'"), `${name} must use the shared upload check`)
    assert.ok(source.includes('uploadedImageAttached && ('), `${name} must render the checkbox only while an upload is attached`)
    assert.ok(source.includes('<EventImageAttestation checked={imageRights} onChange={setImageRights} />'), `${name} must render the shared attestation checkbox`)
    assert.ok(
      source.includes('if (uploadedImageAttached && !imageRights) { toast.error(IMAGE_RIGHTS_ERROR); return }'),
      `${name} submit must stop with Local’s client error while the upload is unattested`,
    )
    assert.ok(source.includes('setUploadedImageUrl(url); setImageRights(false)'), `${name} must treat each new upload as unattested`)
    assert.ok(source.includes(condition), `${name} must key the gate to an upload URL in the field, not to any image`)
    const payloadLines = source.split('\n').filter((line) => line.includes('JSON.stringify'))
    assert.ok(payloadLines.some((line) => line.includes('imageRights')), `${name} must send imageRights — Local’s server check reads it from the body`)
  })
}
