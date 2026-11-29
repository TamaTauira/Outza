'use client'

import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { ImagePlus, Loader2 } from 'lucide-react'

/**
 * Upload control for the promoter event forms. Posts to /api/promoter/events/image (the Local
 * listing pipeline: WebP re-encode, EXIF stripped, public store) and hands the stored URL back,
 * so an uploaded image simply becomes the form's image link. The link field stays as-is.
 */
export function EventImageUpload({ onUploaded }: { onUploaded: (url: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) { toast.error('Choose an image file'); return }
    if (file.size > 8 * 1024 * 1024) { toast.error('That image is over 8 MB.'); return }
    setBusy(true)
    try {
      const fd = new FormData(); fd.append('image', file)
      const res = await fetch('/api/promoter/events/image', { method: 'POST', body: fd })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(j.error ?? 'Could not upload that image'); return }
      onUploaded(j.url)
      toast.success('Image uploaded')
    } catch (err) {
      console.error(err)
      toast.error('Could not upload that image')
    } finally { setBusy(false) }
  }

  return (
    <>
      <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" className="hidden" onChange={upload} />
      <button type="button" onClick={() => ref.current?.click()} disabled={busy} className="h-9 px-3 rounded-md border border-border text-sm font-medium inline-flex items-center gap-2 hover:bg-muted disabled:opacity-60">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}{busy ? 'Uploading…' : 'Upload an image'}
      </button>
    </>
  )
}

/** Small preview of the current image link/upload, shown when the form has one. */
export function EventImagePreview({ url }: { url: string }) {
  if (!url) return null
  return <img src={url} alt="Event image preview" className="h-9 w-14 rounded border border-border object-cover" />
}
