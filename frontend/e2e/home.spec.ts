import { expect, test } from '@playwright/test'
import { demo, expectAccessible, ROOT, signIn } from './helpers'

test('platform home shows live counts and leads to the clinics', async ({ page }) => {
  await signIn(page, ROOT)
  await page.goto('/platform')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  const total = await page.evaluate(async () => {
    const { accessToken } = await (await fetch('/api/v1/auth/refresh', { method: 'POST' })).json()
    const d = await (await fetch('/api/v1/platform/dashboard', { headers: { Authorization: `Bearer ${accessToken}` } })).json()
    return d.activeClinics + d.suspendedClinics
  })
  // Other tests add clinics meanwhile, so the page may be a little behind
  const shown = Number(await page.locator('dl > div').filter({ hasText: 'Registered clinics' }).locator('dd').innerText())
  expect(shown).toBeGreaterThan(0)
  expect(shown).toBeLessThanOrEqual(total)

  const opener = page.getByRole('main').getByRole('listitem').getByRole('button').first()
  await opener.click()
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Open clinic' })).toBeVisible()
  await expectAccessible(page)
  await page.keyboard.press('Escape')
  await expect(opener).toBeFocused()
  await page.getByRole('link', { name: 'Add clinic' }).click()
  await expect(page.getByRole('dialog').getByLabel('Clinic name')).toBeVisible()
})

test('notifications open by keyboard and close again', async ({ page }) => {
  await signIn(page, demo('asha@sunrise.example'))
  const bell = page.getByRole('button', { name: /^Notifications/ })
  await bell.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Waiting for you' }).last()).toBeVisible()
  await expectAccessible(page)
  await page.keyboard.press('Escape')
  await expect(bell).toBeFocused()
})

for (const theme of ['light', 'dark']) {
  test(`home pages have enough contrast in the ${theme} theme`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme)
    await page.goto('/login')
    await expect(page.getByLabel('Email')).toBeVisible()
    await expectAccessible(page)
    await signIn(page, demo('asha@sunrise.example'))
    await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible()
    await expectAccessible(page)
  })
}
