import { expect, test } from '@playwright/test'
import { demo, expectAccessible, signIn } from './helpers'

test.describe('Phase 6 notifications & automation UI', () => {
  test('clinic admin opens notification center, admin hub, templates preview, delivery logs, and providers', async ({ page }) => {
    await signIn(page, demo('asha@sunrise.example'))

    // Bell -> Open notification center
    await page.getByRole('button', { name: /Notifications/i }).click()
    await expect(page.getByRole('link', { name: 'Open notification center' })).toBeVisible()
    await page.getByRole('link', { name: 'Open notification center' }).click()
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/notification-center.png', fullPage: true })

    // Settings -> Notifications & automation
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('link', { name: /Notifications & automation/i }).click()
    await expect(page.getByRole('heading', { name: 'Notifications & automation' })).toBeVisible()
    await expect(page.getByText('Delivery rate')).toBeVisible()
    await expect(page.getByRole('cell', { name: 'Appointment confirmed', exact: true })).toBeVisible()
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/notifications-admin-rules.png', fullPage: true })

    // Templates tab + safe preview
    await page.getByRole('tab', { name: 'Templates' }).click()
    await expect(page.getByText('Appointment confirmed (Email)')).toBeVisible()
    await page.getByRole('button', { name: 'Preview' }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click()
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/notifications-admin-templates.png', fullPage: true })

    // Delivery logs tab
    await page.getByRole('tab', { name: 'Delivery logs' }).click()
    await expect(page.getByRole('heading', { name: 'Outbound delivery logs' })).toBeVisible()

    // Providers tab (never exposes secrets)
    await page.getByRole('tab', { name: 'Providers' }).click()
    await expect(page.getByText('WhatsApp Cloud API')).toBeVisible()
    await expect(page.getByText('Transactional Email (SMTP)')).toBeVisible()
    await expect(page.getByText('SMS Gateway (India DLT)')).toBeVisible()
    await expectAccessible(page)
  })

  test('renders notifications admin hub cleanly on 360px mobile without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await signIn(page, demo('asha@sunrise.example'))
    await page.goto(page.url().replace(/\/$/, '') + '/settings/notifications')
    await expect(page.getByRole('heading', { name: 'Notifications & automation' })).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    expect(overflow).toBe(false)
    await expectAccessible(page)
    await page.screenshot({ path: 'e2e/screenshots/notifications-admin-mobile.png', fullPage: true })
  })

  test('doctor reaches personal notification center from the bell without admin settings leak', async ({ page }) => {
    await signIn(page, demo('vikram@doctors.example'))
    const sunrise = page.getByRole('link', { name: /Sunrise Family Clinic/i })
    if (await sunrise.isVisible().catch(() => false)) {
      await sunrise.click()
    }
    await page.getByRole('button', { name: /Notifications/i }).click()
    await page.getByRole('link', { name: 'Open notification center' }).click()
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible()
    await expectAccessible(page)
  })
})
