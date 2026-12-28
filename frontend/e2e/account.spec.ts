import { expect, test } from '@playwright/test'
import { newClinic, PASSWORD, ROOT, signIn } from './helpers'

test('a person sees their devices and signs another one out', async ({ page: root, browser }) => {
  await signIn(root, ROOT)
  const { admin, adminEmail } = await newClinic(root, browser)
  const other = await (await browser.newContext()).newPage()
  await signIn(other, { email: adminEmail, password: PASSWORD })

  await admin.goto('/account')
  await expect(admin.getByText('(this device)')).toHaveCount(1)
  await admin.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(admin.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0)
  await other.reload()
  await expect(other).toHaveURL(/login/)
})

test('without an e-mail provider, a forgotten password leads to the clinic admin', async ({ page }) => {
  await page.goto('/login')
  await page.getByRole('link', { name: 'Forgot your password?' }).click()
  // The sign-in page has an Email field too
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
  await page.getByLabel('Email').fill('someone@e2e.example')
  await page.getByRole('button', { name: 'Send reset link' }).click()
  await expect(page.getByRole('alert')).toContainText('Ask your clinic admin')
})

test('a wrong code does not sign in', async ({ page }) => {
  await page.goto('/login')
  await page.getByLabel('Email').fill(ROOT.email)
  await page.getByLabel('Password').fill(ROOT.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Code').fill('AAAA-AAAA-AAAA-AAAA')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toContainText('not valid')
  await page.goto('/platform')
  await expect(page).toHaveURL(/login/)
})
