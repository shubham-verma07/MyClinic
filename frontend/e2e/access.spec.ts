import { expect, test } from '@playwright/test'
import { demo, enterRecoveryCode, expectAccessible, ROOT, signIn } from './helpers'

test.describe('signing in', () => {
  test('shows the product name and tagline', async ({ page }) => {
    await page.goto('/login')
    await expect(page).toHaveTitle('Sign in | DocDin')
    await expect(page.getByRole('main').getByRole('img', { name: 'DocDin' })).toBeVisible()
    await expect(page.getByText('Doctor ka poora din, ek jagah.')).toBeVisible()
    await expect(page.locator('meta[name=description]')).toHaveAttribute('content', 'Doctor ka poora din, ek jagah.')
  })

  test('explains a wrong password and keeps the email', async ({ page }) => {
    await page.goto('/login')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText('Enter your password.')).toBeVisible()
    await page.getByLabel('Email').fill('nobody@e2e.example')
    await page.getByLabel('Password').fill('wrong password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.')
    await expect(page.getByLabel('Email')).toHaveValue('nobody@e2e.example')
  })

  test('the narrow menu keeps its icon in view and opens again', async ({ page }) => {
    await signIn(page, demo('asha@sunrise.example'))
    await page.getByRole('button', { name: 'Narrow menu' }).click()
    const menu = page.getByRole('complementary')
    await expect(menu.getByText('DocDin')).toBeAttached()
    await menu.getByRole('link', { name: 'Calendar' }).click()
    await expect(page).toHaveURL(/calendar/)
    await page.getByRole('button', { name: 'Widen menu' }).click()
    await expect(menu.getByRole('img', { name: 'DocDin' })).toBeVisible()
  })

  test('returns to the requested page, survives a reload, and signs out', async ({ page, context }) => {
    await page.goto('/platform/activity')
    await expect(page).toHaveURL(/login/)
    await page.getByLabel('Email').fill(ROOT.email)
    await page.getByLabel('Password').fill(ROOT.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await enterRecoveryCode(page)
    await expect(page).toHaveURL(/platform\/activity/)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Activity history' })).toBeVisible()

    // Tokens stay out of reach of scripts
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }) + document.cookie)).toBe('{}')
    expect((await context.cookies()).find((c) => c.name === 'clinic_refresh')).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' })

    await page.getByRole('button', { name: 'Root Operator' }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/login/)
    await page.goto('/platform')
    await expect(page).toHaveURL(/login/)
  })

  test('explains broken invitation and reset links', async ({ page }) => {
    await page.goto('/invite')
    await expect(page.getByRole('alert')).toContainText('The link is incomplete.')
    await page.goto('/reset-password')
    await expect(page.getByRole('alert')).toContainText('The link is incomplete.')
    await page.goto('about:blank')
    await page.goto(`/invite#token=${'x'.repeat(43)}`)
    await expect(page.getByRole('alert')).toContainText('expired or was already used')
  })
})

test('a doctor at two clinics switches between them and sees each one alone', async ({ page }) => {
  await signIn(page, demo('vikram@doctors.example'))
  await expect(page).toHaveURL(/\/clinics$/)
  await page.getByRole('link', { name: /Lakeside Dental/ }).click()
  await page.getByRole('link', { name: 'Staff' }).click()
  await expect(page.getByRole('heading', { name: 'Imran Sheikh' })).toBeVisible()
  await expect(page.getByText('Neha Patil')).toHaveCount(0)

  await page.getByRole('banner').getByRole('button', { name: 'Dr. Vikram Rao' }).click()
  await page.getByRole('menuitem', { name: 'Switch clinic' }).click()
  await page.getByRole('link', { name: /Sunrise Family Clinic/ }).click()
  await page.getByRole('link', { name: 'Staff' }).click()
  await expect(page.getByRole('heading', { name: 'Neha Patil' })).toBeVisible()
  await expect(page.getByText('Imran Sheikh')).toHaveCount(0)
})

test('a clinic admin cannot reach another clinic or the platform', async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage()
  await signIn(other, demo('imran@lakeside.example'))
  const otherId = new URL(other.url()).pathname.split('/')[2]

  await signIn(page, demo('asha@sunrise.example'))
  await page.goto(`/c/${otherId}/staff`)
  await expect(page.getByRole('heading', { name: 'Your clinics' })).toBeVisible()
  await expect(page.getByText('Lakeside Dental')).toHaveCount(0)
  await page.goto('/platform')
  await expect(page).toHaveURL(/\/c\//)

  // The API refuses too, when asked directly with a valid token
  const statuses = await page.evaluate(async (id) => {
    const { accessToken } = await (await fetch('/api/v1/auth/refresh', { method: 'POST' })).json()
    const headers = { Authorization: `Bearer ${accessToken}`, 'X-Clinic-Id': id }
    return Promise.all(['/clinic/staff', '/clinic/profile', '/platform/clinics'].map(async (p) => (await fetch(`/api/v1${p}`, { headers })).status))
  }, otherId)
  expect(statuses).toEqual([403, 403, 403])
})

for (const [device, viewport] of Object.entries({ phone: { width: 360, height: 740 }, desktop: { width: 1280, height: 800 } })) {
  test.describe(device, () => {
    test.use({ viewport })
    const shot = (name: string) => ({ path: `test-results/screens/${device}-${name}.png`, fullPage: true })

    test('platform pages fit the screen and pass accessibility checks', async ({ page }) => {
      await page.goto('/login')
      await expectAccessible(page)
      await page.screenshot(shot('login'))
      await signIn(page, ROOT)
      for (const path of ['/platform', '/platform/clinics', '/platform/activity', '/account']) {
        await page.goto(path)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await expectAccessible(page)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0)
        await page.screenshot(shot(path.slice(1).replace('/', '-')))
      }
      await page.goto('/platform/clinics?register')
      await expect(page.getByRole('dialog')).toBeVisible()
      await expectAccessible(page)
      await page.screenshot(shot('register'))
      await page.goto('/platform/clinics')
      await page.getByLabel('Search by name or city').fill('Sunrise')
      await page.getByRole('link', { name: 'Sunrise Family Clinic' }).click()
      await expect(page.getByRole('heading', { name: 'Clinic profile' })).toBeVisible()
      await expectAccessible(page)
      await page.screenshot(shot('clinic-detail'))
    })

    test('clinic pages fit the screen and pass accessibility checks', async ({ page }) => {
      await signIn(page, demo('asha@sunrise.example'))
      const base = new URL(page.url()).pathname
      for (const path of ['', '/patients', '/branches', '/staff', '/settings', '/profile', '/activity']) {
        await page.goto(base + path)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await expectAccessible(page)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0)
        await page.screenshot(shot(`clinic${path.replace('/', '-')}`))
      }
      await page.goto(`${base}/staff`)
      await page.getByRole('button', { name: 'Edit Dr. Asha Kulkarni' }).click()
      await expect(page.getByLabel('Specialization')).toHaveValue('Family medicine')
      await expectAccessible(page)
      await page.screenshot(shot('staff-edit'))
      await page.keyboard.press('Escape')
      if (device === 'phone') {
        await page.getByRole('button', { name: 'Open menu' }).click()
        await page.getByRole('link', { name: 'Branches' }).click()
        await expect(page.getByRole('heading', { name: 'Branches' })).toBeVisible()
      }
    })
  })
}
