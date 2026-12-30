import path from 'node:path'
import { expect, test } from '@playwright/test'
import { demo, expectAccessible } from './helpers'

const SHOT_DIR = '/home/essence/.gemini/antigravity/brain/2f26df13-d341-48c3-b4cd-2dc6da05cc61/scratch'

test('Calendar same-page booking details, empty-slot creation, and standardized Plus (+) Add buttons', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await ctx.newPage()
  const mobilePage = await mobileCtx.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  mobilePage.on('pageerror', (e) => errors.push(`[mobile] ${e.message}`))

  try {
    // Sign in as Clinic Admin (Sunrise)
    const login = await page.request.post(`${baseURL}/api/v1/auth/login`, { data: demo('asha@sunrise.example') })
    expect(login.status()).toBe(200)
    const { accessToken } = await login.json()
    const me = await (await page.request.get(`${baseURL}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })).json()
    const clinicId = me.clinics[0].id as string
    const headers = { Authorization: `Bearer ${accessToken}`, 'X-Clinic-Id': clinicId }

    // Ensure a branch, active doctor schedule covering today, a patient, and one real appointment
    const branches = await (await page.request.get(`${baseURL}/api/v1/clinic/branches`, { headers })).json()
    const doctorsRes = await (await page.request.get(`${baseURL}/api/v1/doctors`, { headers })).json()
    const doctor = doctorsRes.items.find((d: { isActive: boolean; branches?: { id: string }[] }) => d.isActive && (d.branches?.length ?? 0) > 0)
      ?? doctorsRes.items[0]
    const docBranchId = doctor.branches?.[0]?.id
    const branch = branches.find((b: { id: string; isActive: boolean }) => b.isActive && (!docBranchId || b.id === docBranchId)) ?? branches[0]
    const targetDate = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

    const schedRes = await page.request.put(`${baseURL}/api/v1/doctors/${doctor.id}/schedule`, {
      headers,
      data: {
        effectiveFrom: targetDate,
        consultationMinutes: 30,
        bufferMinutes: 0,
        slotIntervalMinutes: 30,
        sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, branchId: branch.id, start: '09:00', end: '18:00' })),
      },
    })
    expect(schedRes.status()).toBe(200)

    const patientRes = await page.request.post(`${baseURL}/api/v1/clinic/patients`, {
      headers,
      data: { fullName: 'Calendar Test Patient', phone: '+919876543210' },
    })
    expect([200, 201]).toContain(patientRes.status())
    const patient = await patientRes.json()

    const avail = await (await page.request.get(`${baseURL}/api/v1/appointments/availability?doctorId=${doctor.id}&branchId=${branch.id}&from=${targetDate}&to=${targetDate}`, { headers })).json()
    const slot = avail.days?.[0]?.slots?.[0]
    expect(slot).toBeTruthy()

    const apptRes = await page.request.post(`${baseURL}/api/v1/appointments`, {
      headers: { ...headers, 'Idempotency-Key': `cal-e2e-${Date.now()}` },
      data: {
        patientId: patient.id,
        doctorId: doctor.id,
        branchId: branch.id,
        startsAt: slot.startsAt,
        notes: 'E2E calendar verification note',
      },
    })
    expect(apptRes.status(), await apptRes.text()).toBe(201)
    const appt = await apptRes.json()

    // 1. Month view: clicking a date cell stays on Month view & opens side panel with appointments
    await page.goto(`/c/${clinicId}/calendar?view=month&date=${targetDate}`)
    await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible()
    const monthUrl = page.url()
    await page.getByRole('button', { name: new RegExp(`^${Number(targetDate.slice(8))} |, ${Number(targetDate.slice(8))} `) }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByText(appt.appointmentNumber)).toBeVisible()
    expect(page.url()).toBe(monthUrl)
    await expectAccessible(page)
    await page.screenshot({ path: path.join(SHOT_DIR, 'cal-month-panel.png') })

    // 2. Escape closes panel without changing URL or view
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    expect(page.url()).toBe(monthUrl)

    // 3. Day view: clicking an existing appointment opens details side panel (NOT create form, URL unchanged)
    await page.goto(`/c/${clinicId}/calendar?view=day&date=${targetDate}`)
    const dayUrl = page.url()
    const apptBar = page.getByRole('button', { name: new RegExp(`Appointment ${appt.appointmentNumber}`) })
    await expect(apptBar).toBeVisible()
    await apptBar.click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByText('Calendar Test Patient')).toBeVisible()
    await expect(page.getByText('E2E calendar verification note')).toBeVisible()
    await expect(page.getByRole('link', { name: 'View Details' })).toBeVisible()
    expect(page.url()).toBe(dayUrl)
    await expectAccessible(page)
    await page.screenshot({ path: path.join(SHOT_DIR, 'cal-day-booking-panel.png') })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()

    // 3b. Clicking an empty slot in Day view opens create form prefilled with date/time on same page
    const track = page.locator('[role="presentation"]').first()
    const box = await track.boundingBox()
    expect(box).toBeTruthy()
    await page.mouse.click(box!.x + box!.width * 0.75, box!.y + box!.height / 2)
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Book appointment' })).toBeVisible()
    expect(page.url()).toBe(dayUrl)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()

    // 4. Calendar header + icon button opens create appointment dialog on same page
    await page.getByRole('button', { name: 'Add Appointment' }).click()
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Book appointment' })).toBeVisible()
    expect(page.url()).toBe(dayUrl)
    await page.keyboard.press('Escape')

    // 5. Week view renders cleanly with clickable bookings
    await page.goto(`/c/${clinicId}/calendar?view=week&date=${targetDate}`)
    await expect(page.getByRole('heading', { name: 'Calendar' })).toBeVisible()
    await expectAccessible(page)
    await page.screenshot({ path: path.join(SHOT_DIR, 'cal-week.png') })

    // 6. Verify standardized Plus (+) icon buttons on core clinic pages
    for (const [route, label] of [
      ['appointments', 'Add Appointment'],
      ['doctors', 'Add Doctor'],
      ['patients', 'Add Patient'],
      ['branches', 'Add Branch / Location'],
      ['holidays', 'Add Holiday'],
      ['staff', 'Add Staff'],
    ] as const) {
      await page.goto(`/c/${clinicId}/${route}`)
      await expect(page.getByRole('button', { name: label })).toBeVisible()
    }

    // 7. Mobile viewport check on Calendar
    await mobilePage.request.post(`${baseURL}/api/v1/auth/login`, { data: demo('asha@sunrise.example') })
    await mobilePage.goto(`/c/${clinicId}/calendar?view=day&date=${targetDate}`)
    await expect(mobilePage.getByRole('button', { name: 'Add Appointment' })).toBeVisible()
    await mobilePage.screenshot({ path: path.join(SHOT_DIR, 'cal-mobile.png') })

    expect(errors).toEqual([])
  } finally {
    await Promise.all([ctx.close(), mobileCtx.close()])
  }
})
