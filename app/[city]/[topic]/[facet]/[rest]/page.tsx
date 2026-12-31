import type { Metadata } from 'next'
import { ComboPage, comboMetadata } from '@/lib/combo-page'

// 48-hour ingest cadence (lib/refresh-cadence): hourly ISR is
// enough for date-windowed guide pages (tonight rolls within the
// day); the burst's tag invalidation still forces a fresh refill.
export const revalidate = 3600

type Props = { params: Promise<{ city: string; topic: string; facet: string; rest: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city, topic, facet, rest } = await params
  return comboMetadata(city, [topic, facet, rest])
}

export default async function Page({ params }: Props) {
  const { city, topic, facet, rest } = await params
  return ComboPage({ citySlug: city, segments: [topic, facet, rest] })
}
