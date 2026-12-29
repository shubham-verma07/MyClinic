import { expect, test, type Page } from '@playwright/test'
import { acceptInvitation, demo, expectAccessible, menu, newClinic, ROOT, signIn, takeLink } from './helpers'

/** Next Monday at least a week ahead, so that nothing depends on the day of the run. */
function monday(weeks = 1): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + ((8 - (d.getUTCDay() || 7)) % 7) + 7 * weeks)
  return d.toISOString().slice(0, 10)
}
const choose = async (page: Page, label: string, option: string) => {
  await page.getByRole('combobox', { name: label }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

test('a doctor gets hours, leave and a calendar', async ({ page: root, browser }) => {
  test.setTimeout(90_000)
  await signIn(root, ROOT)
  const { admin } = await newClinic(root, browser)
  const base = new URL(admin.url()).pathname
  const day = monday()
  let doctor!: Page

  await test.step('admin adds a branch and a doctor', async () => {
    await admin.goto(`${base}/branches`)
    await admin.getByRole('button', { name: 'Add branch' }).click()
    await admin.getByLabel('Branch name').fill('Baner')
    await admin.getByRole('dialog').getByRole('button', { name: 'Add branch' }).click()
    await expect(admin.getByRole('heading', { name: 'Baner' })).toBeVisible()

    await admin.getByRole('link', { name: 'Doctors' }).click()
    await expect(admin.getByText('No doctors yet')).toBeVisible()
    await admin.getByRole('button', { name: 'Add doctor' }).click()
    const dialog = admin.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Add doctor' }).click()
    await expect(dialog.getByText('Enter an email address')).toBeVisible()
    await expect(dialog.getByText('Choose at least one branch.')).toBeVisible()
    await dialog.getByLabel('Email').fill(`kiran-${Date.now()}@e2e.example`)
    await dialog.getByLabel('Full name').fill('Dr. Kiran Shah')
    await dialog.getByLabel('Specialization').fill('Pediatrics')
    await dialog.getByLabel('Baner').click()
    await dialog.getByLabel('Minutes per consultation').fill('30')
    await dialog.getByRole('button', { name: 'Add doctor' }).click()
    doctor = await acceptInvitation(browser, await takeLink(admin))
    await admin.getByRole('link', { name: 'Dr. Kiran Shah' }).click()
    await expect(admin.getByText('No weekly hours in force.')).toBeVisible()
  })

  await test.step('admin uploads a picture', async () => {
    await admin.locator('input[type=file]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PIXEL })
    await expect(admin.getByText('Picture saved')).toBeVisible()
    await expect(admin.locator('main img')).toHaveJSProperty('naturalWidth', 256)
    await admin.locator('input[type=file]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') })
    await expect(admin.getByText('This file is not a picture')).toBeVisible()
  })

  await test.step('admin sets the weekly hours', async () => {
    await admin.getByRole('link', { name: 'Change weekly hours' }).click()
    await admin.getByRole('button', { name: 'Add hours on Monday' }).click()
    await admin.getByLabel('From', { exact: true }).fill('10:00')
    await admin.getByLabel('To', { exact: true }).fill('09:00')
    await admin.getByRole('button', { name: 'Save hours' }).click()
    await expect(admin.getByText('Must be after the start.')).toBeVisible()
    await admin.getByLabel('To', { exact: true }).fill('13:00')
    await admin.getByRole('button', { name: 'Add break: Monday' }).click()
    await admin.getByLabel('Break from').fill('12:45')
    await admin.getByLabel('Break to').fill('13:15')
    await admin.getByRole('button', { name: 'Save hours' }).click()
    await expect(admin.getByText('Must be within the working hours.')).toBeVisible()
    await admin.getByLabel('Break from').fill('11:00')
    await admin.getByLabel('Break to').fill('11:30')
    await admin.getByRole('button', { name: 'Copy Monday to other days' }).click()
    await admin.getByRole('menuitem', { name: 'Monday to Friday' }).click()
    await expect(admin.getByLabel('Break from')).toHaveCount(5)
    await admin.getByRole('button', { name: 'Save hours' }).click()
    await expect(admin.getByText('Hours saved')).toBeVisible()
    await expect(admin.getByRole('definition').filter({ hasText: '10:00 am to 1:00 pm, Baner' })).toHaveCount(5)
    await expect(admin.getByText('Lunch break 11:00 am to 11:30 am').first()).toBeVisible()
  })

  await test.step('free times leave out the break', async () => {
    const free = admin.locator('section').filter({ has: admin.getByRole('heading', { name: 'Free times' }) })
    await free.getByRole('button', { name: 'Later' }).click()
    const first = free.locator('dl > div').filter({ hasText: 'Mon' })
    await expect(first.getByRole('listitem')).toHaveText([/10:00/, /10:30/, /11:30/, /12:00/, /12:30/])
  })

  await test.step('admin changes one day', async () => {
    await admin.getByRole('link', { name: 'Change one day' }).click()
    await admin.getByLabel('Date').fill(day)
    await admin.getByRole('button', { name: 'Add hours on this day' }).click()
    await admin.getByLabel('From', { exact: true }).fill('17:00')
    await admin.getByLabel('To', { exact: true }).fill('18:00')
    await admin.getByLabel('Note').fill('Conference in the morning')
    await admin.getByRole('button', { name: 'Save day' }).click()
    await expect(admin.getByText('Conference in the morning')).toBeVisible()
  })

  await test.step('the doctor sees only their own schedule and asks for leave', async () => {
    await expect(doctor.getByRole('link', { name: 'Doctors' })).toHaveCount(0)
    await doctor.getByRole('link', { name: 'My schedule' }).click()
    await expect(doctor.getByRole('definition').filter({ hasText: '10:00 am to 1:00 pm, Baner' })).toHaveCount(5)
    await expect(doctor.getByRole('button', { name: /Edit profile|Stop appointments|Change picture/ })).toHaveCount(0)
    await doctor.getByRole('button', { name: 'Request leave' }).click()
    await doctor.getByRole('dialog').getByRole('button', { name: 'Send request' }).click()
    await expect(doctor.getByText('Choose a date.')).toBeVisible()
    await doctor.getByLabel('First day').fill(monday(2))
    await choose(doctor, 'Reason', 'Medical')
    await doctor.getByRole('dialog').getByRole('button', { name: 'Send request' }).click()
    await expect(doctor.getByText('Leave request sent')).toBeVisible()
    await expect(doctor.getByText('Waiting', { exact: true })).toBeVisible()
  })

  await test.step('the doctor asks for other hours', async () => {
    await doctor.getByRole('link', { name: 'Request other hours' }).click()
    await doctor.getByRole('button', { name: 'Remove hours: Friday' }).click()
    await doctor.getByLabel('Message to your admin').fill('Fridays off, please')
    await doctor.getByRole('button', { name: 'Send request' }).click()
    await expect(doctor.getByText('Request sent to your clinic admin')).toBeVisible()
  })

  await test.step('the admin decides on both', async () => {
    await admin.goto(base)
    await expect(admin.getByText('2 requests from doctors are waiting')).toBeVisible()
    await admin.getByRole('link', { name: 'Decide' }).click()
    await expect(admin.getByText('Fridays off, please')).toBeVisible()
    await expectAccessible(admin)
    await admin.getByRole('button', { name: /^Refuse: Dr. Kiran Shah, hours/ }).click()
    await admin.getByLabel('Answer to the doctor').fill('Not this month')
    await admin.getByRole('button', { name: 'Refuse request' }).click()
    await expect(admin.getByText('Hours refused')).toBeVisible()
    await expect(admin.getByRole('button', { name: /^Approve: Dr. Kiran Shah, hours/ })).toHaveCount(0)
    await admin.getByRole('button', { name: /^Approve: Dr. Kiran Shah/ }).click()
    await admin.getByRole('button', { name: 'Approve request' }).click()
    await expect(admin.getByText('Leave approved')).toBeVisible()
    await doctor.reload()
    await expect(doctor.getByText('Approved', { exact: true })).toBeVisible()
  })

  await test.step('admin adds a holiday, the calendar shows everything', async () => {
    await admin.getByRole('link', { name: 'Holidays' }).click()
    await admin.getByRole('button', { name: 'Add holiday' }).click()
    await admin.getByLabel('Name').fill('Clinic day')
    await admin.getByLabel('Date', { exact: true }).fill(monday(3))
    await admin.getByRole('dialog').getByRole('button', { name: 'Add holiday' }).click()
    await expect(admin.getByText('Holiday added')).toBeVisible()

    await admin.goto(`${base}/calendar?date=${day}`)
    await admin.getByRole('button', { name: /Monday/ }).click()
    const details = admin.getByRole('dialog')
    await expect(details).toContainText('Conference in the morning')
    await expect(details).toContainText('5:00 pm to 6:00 pm, Baner')
    await admin.keyboard.press('Escape')
    await admin.getByRole('button', { name: 'Next week' }).click()
    await expect(admin.getByRole('button', { name: /Monday.*Leave/ })).toBeVisible()
    await admin.getByRole('button', { name: 'Next week' }).click()
    await expect(admin.getByRole('button', { name: /Monday.*Holiday/ })).toBeVisible()
    await expect(admin.getByText('Clinic day')).toBeVisible()
    await admin.goBack()
    await expect(admin.getByRole('button', { name: /Monday.*Leave/ })).toBeVisible()
  })

  await test.step('admin stops appointments', async () => {
    await admin.goto(`${base}/doctors`)
    await admin.getByRole('link', { name: 'Dr. Kiran Shah' }).click()
    await admin.getByRole('button', { name: 'Stop appointments' }).click()
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Stop appointments' }).click()
    await expect(admin.getByText('Not taking appointments').first()).toBeVisible()
    await expect(admin.getByRole('button', { name: 'Take appointments' })).toBeVisible()
  })
})

test('a receptionist looks but does not change', async ({ page }) => {
  await signIn(page, demo('neha@sunrise.example'))
  const base = new URL(page.url()).pathname
  await menu(page, 'Doctors').click()
  // Neha works in Erandwane, Dr. Rao in Baner
  await expect(page.getByRole('link', { name: 'Dr. Asha Kulkarni' })).toBeVisible()
  await expect(page.getByText('Dr. Vikram Rao')).toHaveCount(0)
  await page.getByRole('link', { name: 'Dr. Asha Kulkarni' }).click()
  await expect(page.getByRole('definition').filter({ hasText: '9:30 am to 1:30 pm' })).toHaveCount(6)
  const main = page.getByRole('main')
  await expect(main.getByRole('button', { name: /Edit|Stop|Add leave|Remove/ })).toHaveCount(0)
  await expect(main.getByRole('link', { name: /Change|Request/ })).toHaveCount(0)
  await page.goto(`${page.url()}/hours`)
  await expect(page.getByText('Your clinic admin sets the hours.')).toBeVisible()
  await page.goto(`${base}/holidays`)
  await expect(main.getByRole('button', { name: /Add|Edit|Delete/ })).toHaveCount(0)
})

test('the calendar moves, filters and keeps its state in the address', async ({ page }) => {
  await signIn(page, demo('asha@sunrise.example'))
  const base = new URL(page.url()).pathname
  await page.goto(`${base}/calendar?date=2027-01-26`)
  await expect(page.getByRole('heading', { name: '25 Jan to 31 Jan 2027' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Dr. Vikram Rao/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Dr. Vikram Rao, .*26 Jan.*Holiday/ })).toBeVisible()
  await choose(page, 'Branch', 'Baner')
  await expect(page.getByRole('main').getByText('Dr. Asha Kulkarni')).toHaveCount(0)
  await choose(page, 'Branch', 'All branches')
  await page.getByRole('button', { name: 'Month', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'January 2027' })).toBeVisible()
  await page.getByRole('button', { name: 'Next month' }).click()
  await expect(page.getByRole('heading', { name: 'February 2027' })).toBeVisible()
  await page.getByRole('button', { name: /^Mon, 1 Feb/ }).click()
  await expect(page.getByRole('heading', { name: 'Monday, 1 February 2027' })).toBeVisible()
  await page.getByRole('main').getByRole('button', { name: /^Dr. Asha Kulkarni/ }).click()
  await expect(page.getByRole('dialog')).toContainText('5:00 pm to 8:00 pm, Erandwane')
  await page.keyboard.press('Escape')
  await choose(page, 'Availability', 'Leave')
  await expect(page.getByText('No doctor matches these filters.')).toBeVisible()
  await page.reload()
  await expect(page.getByText('No doctor matches these filters.')).toBeVisible()
  await page.getByRole('button', { name: 'List', exact: true }).click()
  await choose(page, 'Appointment status', 'No-show')
  await expect(page).toHaveURL(/view=list.*booking=NO_SHOW|booking=NO_SHOW.*view=list/)
  await expect(page.getByText('No appointments match in this week.')).toBeVisible()
  await expectAccessible(page)
  await page.getByRole('button', { name: 'Today' }).click()
  await expect(page).not.toHaveURL(/date=/)
})

for (const [device, viewport] of Object.entries({ phone: { width: 360, height: 740 }, tablet: { width: 820, height: 1100 }, desktop: { width: 1280, height: 800 } })) {
  test(`scheduling pages fit a ${device} and pass accessibility checks`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize(viewport)
    await signIn(page, demo('asha@sunrise.example'))
    const base = new URL(page.url()).pathname
    const check = async (name: string) => {
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expectAccessible(page)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0)
      await page.screenshot({ path: `test-results/screens/${device}-${name}.png`, fullPage: true })
    }
    const pages = {
      doctors: '/doctors', me: '/me', leave: '/leave', holidays: '/holidays', 'calendar-week': '/calendar?date=2027-01-26', 'calendar-day': '/calendar?view=day&date=2027-01-27',
      'calendar-month': '/calendar?view=month&date=2027-01-26',
    }
    for (const [name, path] of Object.entries(pages)) {
      await page.goto(base + path)
      await check(name)
    }
    await page.goto(`${base}/doctors`)
    await page.getByRole('link', { name: 'Dr. Vikram Rao' }).click()
    await expect(page.getByRole('heading', { name: 'Weekly hours' })).toBeVisible()
    const id = page.url().split('/').at(-1)
    await page.goto(`${base}/doctors/${id}/hours`)
    await expect(page.getByLabel('Break from')).toHaveCount(6)
    await check('hours')
    for (const view of ['week', 'month']) {
      await page.goto(`${base}/calendar?view=${view}&date=2027-01-26&doctor=${id}`)
      await check(`calendar-${view}-one`)
    }
    await page.goto(`${base}/doctors`)
    for (const button of ['Add doctor', 'Scheduling rules']) {
      await page.getByRole('button', { name: button }).click()
      await expect(page.getByRole('dialog').getByRole('combobox').or(page.getByRole('dialog').getByLabel('Baner')).first()).toBeVisible()
      await expectAccessible(page)
      await page.screenshot({ path: `test-results/screens/${device}-${button.replace(' ', '-').toLowerCase()}.png` })
      await page.keyboard.press('Escape')
    }
    await page.goto(`${base}/leave`)
    await page.getByRole('button', { name: 'Add leave' }).click()
    await expectAccessible(page)
    await page.screenshot({ path: `test-results/screens/${device}-add-leave.png` })
  })
}
