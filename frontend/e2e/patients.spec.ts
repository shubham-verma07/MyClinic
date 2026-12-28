import { expect, test } from '@playwright/test'
import { demo, expectAccessible, menu, signIn, unique } from './helpers'

test('reception adds, finds and changes a patient; the admin sees who looked', async ({ page, browser }) => {
  const name = unique('Meera')
  const digits = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`
  await signIn(page, demo('neha@sunrise.example'))
  await menu(page, 'Patients').click()
  await page.getByRole('button', { name: 'Add patient' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Add patient' }).click()
  await expect(dialog.getByText("Enter the patient's name")).toBeVisible()
  await dialog.getByLabel('Full name').fill(name)
  await dialog.getByLabel('Phone (optional)').fill('123')
  await dialog.getByRole('button', { name: 'Add patient' }).click()
  await expect(dialog.getByLabel('Phone (optional)')).toHaveAttribute('aria-invalid', 'true')
  await dialog.getByLabel('Phone (optional)').fill(digits)
  await dialog.getByRole('button', { name: 'Add patient' }).click()

  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(page.getByRole('main').getByRole('link', { name: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}` })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Who has seen this record' })).toHaveCount(0)
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Edit patient' }).click()
  await dialog.getByLabel('Under 18').click()
  await dialog.getByRole('button', { name: 'Save patient' }).click()
  await expect(page.getByText('Under 18', { exact: true })).toBeVisible()

  // The list never shows a whole number, and finds one only when it is complete
  await menu(page, 'Patients').click()
  await page.getByLabel('Search by name or phone').fill(digits.slice(0, 5))
  await expect(page.getByText('Enter the whole phone number to find it.')).toBeVisible()
  await page.getByLabel('Search by name or phone').fill(digits)
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1)
  await expect(page.getByRole('main').getByRole('listitem')).toContainText(`••••${digits.slice(-4)}`)
  await expect(page.getByRole('main')).not.toContainText(digits)
  await page.getByRole('link', { name }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  const address = new URL(page.url()).pathname

  const admin = await (await browser.newContext()).newPage()
  await signIn(admin, demo('asha@sunrise.example'))
  await admin.goto(address)
  await expect(admin.getByRole('heading', { name: 'Who has seen this record' })).toBeVisible()
  const added = admin.getByText('Neha Patil added the patient')
  while (!(await added.isVisible())) {
    const next = admin.getByRole('button', { name: 'Next' })
    if (!(await next.isVisible()) || !(await next.isEnabled())) break
    await next.click()
    await expect(admin.locator('[aria-busy=true]')).toHaveCount(0)
  }
  await expect(added).toBeVisible()
  await expectAccessible(admin)
})

test('a doctor reads patients without changing them', async ({ page }) => {
  await signIn(page, demo('vikram@doctors.example'))
  await page.getByRole('link', { name: /Sunrise Family Clinic/ }).click()
  await menu(page, 'Patients').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Patients' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Add (the first )?patient/ })).toHaveCount(0)
})

test('patients of another clinic stay out of reach', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage()
  await signIn(other, demo('imran@lakeside.example'))
  const lakeside = new URL(other.url()).pathname.split('/')[2]
  await signIn(page, demo('asha@sunrise.example'))
  const status = await page.evaluate(async (id) => {
    const { accessToken } = await (await fetch('/api/v1/auth/refresh', { method: 'POST' })).json()
    return (await fetch('/api/v1/clinic/patients', { headers: { Authorization: `Bearer ${accessToken}`, 'X-Clinic-Id': id } })).status
  }, lakeside)
  expect(status).toBe(403)
})
