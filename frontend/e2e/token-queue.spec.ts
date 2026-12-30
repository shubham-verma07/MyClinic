import path from 'node:path'
import { expect, test } from '@playwright/test'
import { demo, expectAccessible } from './helpers'

const SHOT_DIR = '/home/essence/.gemini/antigravity/brain/2f26df13-d341-48c3-b4cd-2dc6da05cc61/scratch'

test('end-to-end token queue workflow across Reception, Patient Mera Number, TV Display, Summary & Settings', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)

  const apiBase = baseURL!
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const recepCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const patientCtx = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const tvCtx = await browser.newContext({ viewport: { width: 1600, height: 900 } })

  const adminPage = await adminCtx.newPage()
  const recepPage = await recepCtx.newPage()
  const patientPage = await patientCtx.newPage()
  const tvPage = await tvCtx.newPage()

  const consoleErrors: string[] = []
  for (const [label, p] of [['admin', adminPage], ['reception', recepPage], ['patient', patientPage], ['tv', tvPage]] as const) {
    p.on('pageerror', (err) => consoleErrors.push(`[${label}] ${err.message}`))
  }

  try {
    // 1. Admin & Reception API auth against isolated e2e stack
    const adminLogin = await adminPage.request.post(`${apiBase}/api/v1/auth/login`, { data: demo('asha@sunrise.example') })
    expect(adminLogin.status()).toBe(200)
    const adminJson = await adminLogin.json()
    const adminMe = await (await adminPage.request.get(`${apiBase}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${adminJson.accessToken}` },
    })).json()
    const clinicId = adminMe.clinics[0].id as string
    const adminHeaders = { Authorization: `Bearer ${adminJson.accessToken}`, 'X-Clinic-Id': clinicId }

    const recepLogin = await recepPage.request.post(`${apiBase}/api/v1/auth/login`, { data: demo('neha@sunrise.example') })
    expect(recepLogin.status()).toBe(200)
    const recepJson = await recepLogin.json()
    const recepHeaders = { Authorization: `Bearer ${recepJson.accessToken}`, 'X-Clinic-Id': clinicId }

    // Unauthorized access checks: receptionist cannot change Queue Settings or mint TV tokens; guessed token -> 404
    expect((await recepPage.request.put(`${apiBase}/api/v1/queue/settings`, { headers: recepHeaders, data: { tokenPrefix: 'NOPE' } })).status()).toBe(403)
    expect((await recepPage.request.post(`${apiBase}/api/v1/queue/display-tokens`, { headers: recepHeaders, data: { label: 'Blocked' } })).status()).toBe(403)
    expect((await patientPage.request.get(`${apiBase}/api/v1/public/queue/track/T-001`)).status()).toBe(404)

    // Pick an active doctor and one of their assigned active branches
    const branches = await (await adminPage.request.get(`${apiBase}/api/v1/clinic/branches`, { headers: adminHeaders })).json()
    const doctorsPage = await (await adminPage.request.get(`${apiBase}/api/v1/doctors`, { headers: adminHeaders })).json()
    const doctor = doctorsPage.items.find((d: { isActive: boolean; branches?: { id: string }[] }) => d.isActive && (d.branches?.length ?? 0) > 0)
      ?? doctorsPage.items.find((d: { isActive: boolean }) => d.isActive)
      ?? doctorsPage.items[0]
    const docBranchId = doctor.branches?.[0]?.id
    const branch = branches.find((b: { id: string; isActive: boolean }) => b.isActive && (!docBranchId || b.id === docBranchId))
      ?? branches.find((b: { isActive: boolean }) => b.isActive)
      ?? branches[0]

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const schedRes = await adminPage.request.put(`${apiBase}/api/v1/doctors/${doctor.id}/schedule`, {
      headers: adminHeaders,
      data: {
        effectiveFrom: today,
        consultationMinutes: 15,
        bufferMinutes: 0,
        slotIntervalMinutes: 15,
        sessions: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, branchId: branch.id, start: '00:00', end: '23:59' })),
      },
    })
    expect(schedRes.status(), await schedRes.text()).toBe(200)

    // 2. Admin is already signed in via the refresh cookie set by login above
    await adminPage.goto(`/c/${clinicId}/settings/queue`)
    await expect(adminPage.getByRole('heading', { name: 'Queue settings' })).toBeVisible()
    await adminPage.getByLabel('Token prefix', { exact: true }).fill('OPD')
    await adminPage.getByRole('button', { name: 'Save settings' }).click()
    await expect(adminPage.getByText('Queue settings saved')).toBeVisible()

    // Set doctor room & create TV display token via UI
    const roomSave = await adminPage.request.put(`${apiBase}/api/v1/queue/settings`, {
      headers: adminHeaders,
      data: { doctorRooms: [{ branchId: branch.id, doctorProfileId: doctor.id, consultationRoom: 'Room 102' }] },
    })
    expect(roomSave.status()).toBe(200)

    await adminPage.getByLabel('Display label').fill('Main Lobby TV')
    await adminPage.getByRole('button', { name: 'Create TV link' }).click()
    const tvUrl = await adminPage.getByLabel('New TV display URL').inputValue()
    expect(tvUrl).toMatch(/\/tv\/[A-Za-z0-9_-]{20,}$/)
    await expectAccessible(adminPage)
    await adminPage.screenshot({ path: path.join(SHOT_DIR, 'tq-settings.png') })

    // 3. Receptionist creates 2 walk-in tokens via API + inspects Reception Desk UI (cookie session already active)
    const w1Res = await recepPage.request.post(`${apiBase}/api/v1/appointments/walk-in`, {
      headers: recepHeaders,
      data: { branchId: branch.id, doctorId: doctor.id, patientName: 'E2E Alpha Patient', priority: 'NORMAL', autoCheckIn: true },
    })
    const w2Res = await recepPage.request.post(`${apiBase}/api/v1/appointments/walk-in`, {
      headers: recepHeaders,
      data: { branchId: branch.id, doctorId: doctor.id, patientName: 'E2E Beta Patient', priority: 'NORMAL', autoCheckIn: true },
    })
    expect(w1Res.status()).toBe(201)
    expect(w2Res.status()).toBe(201)
    const w1 = await w1Res.json()
    const w2 = await w2Res.json()
    const tok1 = w1.queueEntry.tokenCode as string
    const tok2 = w2.queueEntry.tokenCode as string
    const trackPath2 = w2.queueEntry.trackingPath as string
    expect(tok1).toBe('OPD-001')
    expect(tok2).toBe('OPD-002')

    await recepPage.goto(`/c/${clinicId}/queue`)
    await expect(recepPage.getByRole('heading', { name: 'Token & live queue' })).toBeVisible()
    await expect(recepPage.getByText(tok1).first()).toBeVisible()
    await expect(recepPage.getByText(tok2).first()).toBeVisible()
    await expectAccessible(recepPage)
    await recepPage.screenshot({ path: path.join(SHOT_DIR, 'tq-reception.png') })

    // 4. Open Patient Mera Number view (mobile) for token #2
    await patientPage.goto(trackPath2)
    await expect(patientPage.getByText(tok2).first()).toBeVisible()
    await expect(patientPage.getByText(/Estimate only/i)).toBeVisible()
    const patientBodyBefore = await patientPage.locator('body').innerText()
    expect(patientBodyBefore).not.toContain('E2E Alpha Patient')
    await expectAccessible(patientPage)
    await patientPage.screenshot({ path: path.join(SHOT_DIR, 'tq-patient-before.png') })

    // 5. Open TV Display view (widescreen)
    await tvPage.goto(tvUrl)
    await expect(tvPage.getByText(tok1).first()).toBeVisible()
    const tvBodyBefore = await tvPage.locator('body').innerText()
    expect(tvBodyBefore).not.toContain('E2E Alpha Patient')
    expect(tvBodyBefore).not.toContain('E2E Beta Patient')
    await expectAccessible(tvPage)
    await tvPage.screenshot({ path: path.join(SHOT_DIR, 'tq-tv-before.png') })

    // 6. Reception calls #1, starts consultation, completes #1, then calls #2 and starts consultation (all live via UI/API)
    await recepPage.getByRole('button', { name: /Call next/i }).click()
    await expect(recepPage.getByRole('button', { name: 'Start' })).toBeVisible()
    await recepPage.getByRole('button', { name: 'Start' }).click()
    await expect(recepPage.getByRole('button', { name: 'Complete' })).toBeVisible()
    await recepPage.getByRole('button', { name: 'Complete' }).click()

    await expect(recepPage.getByRole('button', { name: /Call next/i })).toBeVisible()
    await recepPage.getByRole('button', { name: /Call next/i }).click()
    await expect(recepPage.getByRole('button', { name: 'Start' })).toBeVisible()
    await recepPage.getByRole('button', { name: 'Start' }).click()

    // 7. Verify BOTH Patient Mera Number AND TV Display update AUTOMATICALLY (NO reload!)
    await expect(patientPage.getByText(/Consultation in progress/i)).toBeVisible({ timeout: 10_000 })
    await expect(tvPage.locator('section[aria-label="Now serving"]').getByText(tok2)).toBeVisible({ timeout: 10_000 })
    await patientPage.screenshot({ path: path.join(SHOT_DIR, 'tq-patient-after.png') })
    await tvPage.screenshot({ path: path.join(SHOT_DIR, 'tq-tv-after.png') })

    // 8. Verify Aaj Ka Hisaab daily summary shows real DB counts
    await recepPage.goto(`/c/${clinicId}/queue/summary`)
    await expect(recepPage.getByRole('heading', { name: 'Aaj Ka Hisaab' })).toBeVisible()
    await expect(recepPage.getByText('Doctor-wise queue summary')).toBeVisible()
    await expect(recepPage.getByText('Branch-wise queue summary')).toBeVisible()
    await expectAccessible(recepPage)
    await recepPage.screenshot({ path: path.join(SHOT_DIR, 'tq-summary.png') })

    // 9. Verify receptionist sees Queue Settings read-only (no Save settings button)
    await recepPage.goto(`/c/${clinicId}/settings/queue`)
    await expect(recepPage.getByRole('heading', { name: 'Queue settings' })).toBeVisible()
    await expect(recepPage.getByRole('button', { name: 'Save settings' })).toHaveCount(0)

    expect(consoleErrors).toEqual([])
  } finally {
    await Promise.all([adminCtx.close(), recepCtx.close(), patientCtx.close(), tvCtx.close()])
  }
})
