import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'

const file = process.env.QA_ACCOUNTS_FILE
const accounts = file ? JSON.parse(readFileSync(file, 'utf8')).accounts as { key: string; email: string; password: string }[] : []
const byKey = Object.fromEntries(accounts.map((a) => [a.key, a]))

async function signIn(page: import('@playwright/test').Page, key: string) {
  const account = byKey[key]
  await page.goto('/login')
  await page.getByLabel('Email', { exact: true }).fill(account.email)
  await page.getByLabel('Password', { exact: true }).fill(account.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20000 })
}

test.beforeEach(() => {
  test.skip(!file, 'QA account file is only on the machine that created the accounts')
})

test('promoter dashboard opens for the North organiser', async ({ page }) => {
  await signIn(page, 'promoter-1')
  await page.goto('/promoter')
  await expect(page.getByText('Promoter dashboard').first()).toBeVisible()
  await expect(page.getByText('QA fixture Organiser North').first()).toBeVisible()
})

test('admin dashboard opens for the synthetic admin', async ({ page }) => {
  await signIn(page, 'admin-1')
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Admin' })).toBeVisible()
})

test('venue dashboard opens for Hall North and not as a signed-out page', async ({ page }) => {
  await signIn(page, 'venue-1')
  await page.goto('/venue/qa-venue-north')
  await expect(page.getByText('QA fixture Hall North').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: /welcome back/i })).toHaveCount(0)
})

test('consumer account page opens', async ({ page }) => {
  await signIn(page, 'consumer-1')
  await page.goto('/account')
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible()
})

test('profile gate never ambushes Plan or Save on an event (C6)', async ({ page }) => {
  await signIn(page, 'consumer-1')
  await page.goto('/')
  // The post-join profile step may only present at a natural break —
  // this home load is one. If it is waiting on this account, skip it
  // and prove the skip holds for the rest of the session: it must not
  // re-fire on the taps below. (A truly fresh account cannot be
  // minted from the QA file, so the gate may not be waiting at all;
  // the assertions that follow hold either way.)
  const gate = page.getByRole('dialog', { name: 'Make it yours' })
  const gateShown = await gate.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)
  if (gateShown) {
    await page.getByRole('button', { name: 'Skip for now' }).click()
    await expect(gate).toHaveCount(0)
  }
  // Open an event. The peek — not the profile card — is what opens,
  // and tapping Plan opens the plan panel, not the gate.
  await page.locator('a[href^="/events/"]').first().click()
  const peek = page.locator('[role="dialog"]')
  await expect(peek).toBeVisible()
  await expect(gate).toHaveCount(0)
  const title = (await peek.locator('h2').first().textContent())?.trim()
  await peek.getByRole('button', { name: 'Add to a plan' }).click()
  await expect(page.getByText('Shortlist it with friends')).toBeVisible()
  await expect(gate).toHaveCount(0)
  // Tapping Save registers the save and confirms it on the button,
  // and the item is there in Saved afterwards.
  if (await peek.getByRole('button', { name: 'Saved', exact: true }).count() === 0) {
    await peek.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(peek.getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
  }
  await page.goto('/saved')
  await expect(page.getByText(title ?? '').first()).toBeVisible()
  await expect(gate).toHaveCount(0)
})
