import assert from 'node:assert/strict'
import test from 'node:test'
import { runBackfillBatch } from './display-backfill-run'

const STORE_ENV = ['AWS_BUCKET_NAME', 'AWS_REGION', 'AWS_ENDPOINT_URL_S3', 'S3_ENDPOINT'] as const

test('a batch refuses before any write when the storage target is not configured', async () => {
  const saved = STORE_ENV.map((key) => [key, process.env[key]] as const)
  for (const key of STORE_ENV) delete process.env[key]
  try {
    const result = await runBackfillBatch(new Date())
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.message, /AWS_BUCKET_NAME/)
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
