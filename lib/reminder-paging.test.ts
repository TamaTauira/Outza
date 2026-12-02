import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { pageReminderUsers, REMINDER_USER_PAGE, type ReminderUserRow } from './reminder-paging'

// B3 red review F9: sendDueReminders read its eligible accounts with a
// bare `take: 200` and no ordering, so the same first 200 accounts were
// re-read on every run and anyone past the cap was never reminded.
// These pins hold the fix: the sender pages through the whole eligible
// set in id order, visiting every account exactly once per run.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

/** A fake user table honouring the cursor contract pageReminderUsers relies on. */
function fakeTable(size: number) {
  const rows: ReminderUserRow[] = Array.from({ length: size }, (_, i) => ({
    id: `u${String(i).padStart(5, '0')}`,
    email: `user${i}@example.com`,
  }))
  const calls: { afterId: string | null; take: number }[] = []
  const fetchPage = async (afterId: string | null, take: number) => {
    calls.push({ afterId, take })
    const start = afterId === null ? 0 : rows.findIndex((r) => r.id === afterId) + 1
    return rows.slice(start, start + take)
  }
  return { rows, calls, fetchPage }
}

test('a population past the old 200 cap is fully covered, each account exactly once, in id order', async () => {
  const { rows, calls, fetchPage } = fakeTable(450)
  const visited: string[] = []
  const checked = await pageReminderUsers(fetchPage, async (user) => { visited.push(user.id) })
  assert.equal(checked, 450)
  assert.deepEqual(visited, rows.map((r) => r.id), 'every account visited once, in ascending id order')
  assert.equal(new Set(visited).size, 450, 'nobody visited twice')
  assert.ok(calls.length >= 3, 'the walk took more than the old single capped read')
  assert.ok(calls.every((c) => c.take === REMINDER_USER_PAGE), 'every page read uses the page size')
  assert.equal(calls[0].afterId, null)
  assert.equal(calls[1].afterId, rows[REMINDER_USER_PAGE - 1].id, 'page 2 resumes after page 1\'s last id')
})

test('an exact multiple of the page size still terminates and covers everyone', async () => {
  const { rows, fetchPage } = fakeTable(400)
  const visited: string[] = []
  const checked = await pageReminderUsers(fetchPage, async (user) => { visited.push(user.id) })
  assert.equal(checked, 400)
  assert.deepEqual(visited, rows.map((r) => r.id))
})

test('a small population is a single page; an empty one visits nobody', async () => {
  const small = fakeTable(3)
  const visited: string[] = []
  assert.equal(await pageReminderUsers(small.fetchPage, async (u) => { visited.push(u.id) }), 3)
  assert.equal(visited.length, 3)
  assert.equal(small.calls.length, 1)

  const empty = fakeTable(0)
  assert.equal(await pageReminderUsers(empty.fetchPage, async () => { assert.fail('no visits expected') }), 0)
})

test('sendDueReminders pages by cursor in id order — no bare capped read remains', () => {
  const src = read('./watch-mail.ts')
  const start = src.indexOf('export async function sendDueReminders()')
  assert.ok(start >= 0, 'watch-mail must keep sendDueReminders')
  const body = src.slice(start, src.indexOf('\n}', start))
  assert.match(body, /pageReminderUsers\(/, 'the sender must walk the eligible set with the cursor pager')
  assert.match(body, /orderBy: \{ id: 'asc' \}/, 'the page read must order by id for a stable cursor walk')
  assert.match(body, /cursor: \{ id: afterId \}, skip: 1/, 'the page read must resume after the cursor id')
  assert.doesNotMatch(body, /take:\s*200\s*[,}]/, 'the old bare take: 200 read must be gone')
})
