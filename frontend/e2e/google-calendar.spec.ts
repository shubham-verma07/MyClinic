import { expect, test } from '@playwright/test'
import { demo, expectAccessible, signIn } from './helpers'

test.describe('Google Calendar integration UI', () => {
  test('doctor opens Calendar Integration settings, sees honest Not Connected state and OAuth setup banner', async ({ page }) => {
    await signIn(page, demo('vikram@doctors.example'))
    // Vikram works at two clinics; pick Sunrise Family Clinic if on chooser.
    const sunrise = page.getByRole('link', { name: /Sunrise Family Clinic/i })
    const settingsLink = page.getByRole('link', { name: 'Settings' })
    await expect(settingsLink.or(sunrise)).toBeVisible()
    if (await sunrise.isVisible()) {
      await sunrise.click()
    }
    await settingsLink.click()
    await page.getByRole('link', { name: /Calendar integration/i }).click()

    await expect(page.getByRole('heading', { name: 'Calendar Integration' })).toBeVisible()
    await expect(page.getByText('Not Connected')).toBeVisible()
    await expect(page.getByText('Google OAuth is not configured on this server.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Connect Google Account' })).toBeDisabled()
    await expect(page.getByText('No open Google Calendar conflicts.')).toBeVisible()
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/doctor-calendar-integration.png', fullPage: true })
  })

  test('clinic admin opens Google Calendar dashboard, switches tabs, and views calendar filters', async ({ page }) => {
    await signIn(page, demo('asha@sunrise.example'))
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: /Google Calendar \(clinic\)/i }).click()

    await expect(page.getByRole('heading', { name: 'Google Calendar' })).toBeVisible()
    await expect(page.getByText('Total doctors')).toBeVisible()
    await expect(page.getByText('Open conflicts')).toBeVisible()
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/admin-google-calendar-dashboard.png', fullPage: true })

    await page.getByRole('tab', { name: /Conflicts/i }).click()
    await expect(page.getByRole('heading', { name: 'Calendar conflicts' })).toBeVisible()

    await page.getByRole('tab', { name: 'Sync jobs' }).click()
    await expect(page.getByRole('heading', { name: 'Background sync jobs' })).toBeVisible()

    await page.getByRole('tab', { name: 'Sync history' }).click()
    await expect(page.getByRole('heading', { name: 'Sanitized sync history' })).toBeVisible()

    await page.getByRole('link', { name: 'Calendar', exact: true }).first().click()
    await expect(page.getByLabel('Event type')).toBeVisible()
    await expect(page.getByLabel('Sync status')).toBeVisible()
    await expect(page.getByText('External busy (Google)')).toBeVisible()
    await expect(page.getByText('Calendar conflict')).toBeVisible()
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/calendar-with-google-filters.png', fullPage: true })
  })

  test('renders mobile layout (360x740) cleanly without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await signIn(page, demo('asha@sunrise.example'))
    await page.goto(page.url().replace(/\/$/, '') + '/integrations/google-calendar')
    await expect(page.getByRole('heading', { name: 'Google Calendar' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    expect(overflow).toBe(false)
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/admin-google-calendar-mobile.png', fullPage: true })
  })
})
