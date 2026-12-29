import { expect, test, type Locator, type Page } from '@playwright/test'
import { demo, expectAccessible, menu, signIn, unique } from './helpers'

/** Future working day (Mon–Sat) avoiding annual demo holidays and scheduling.spec.ts fixed dates. */
function futureWorkday(daysAhead: number): string {
  const d = new Date()
  d.setUTCHours(12, 0, 0, 0)
  d.setUTCDate(d.getUTCDate() + daysAhead)
  for (;;) {
    const iso = d.toISOString().slice(0, 10)
    const mmdd = iso.slice(5)
    const reserved = iso >= '2027-01-25' && iso <= '2027-02-07'
    const holiday = mmdd === '01-26' || mmdd === '08-15' || mmdd === '10-02'
    if (d.getUTCDay() !== 0 && !holiday && !reserved) return iso
    d.setUTCDate(d.getUTCDate() + 1)
  }
}

const randomPhone = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`
const formatIndianPhone = (digits: string) => `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`
const maskDigits = (digits: string) => `••••${digits.slice(-4)}`

const choose = async (scope: Locator, label: string, option: string) => {
  await scope.getByRole('combobox', { name: label }).click()
  await scope.page().getByRole('option', { name: option, exact: true }).click()
}

/** Adds a patient through the Patients page UI and returns its id and pathname. */
async function addPatient(page: Page, name: string, digits: string): Promise<{ id: string; pathname: string }> {
  await menu(page, 'Patients').click()
  await page.getByRole('button', { name: /Add (the first )?patient/ }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Full name').fill(name)
  await dialog.getByLabel('Phone (optional)').fill(digits)
  await dialog.getByRole('button', { name: 'Add patient' }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  const pathname = new URL(page.url()).pathname
  return { id: pathname.split('/').at(-1)!, pathname }
}

/** Books an appointment via the Book appointment dialog and returns its number and detail path. */
async function bookAppointment(
  page: Page,
  opts: {
    patientName: string
    branch: string
    doctor: string
    date: string
    notes?: string
    slotIndex?: number
  },
): Promise<{ appointmentNumber: string; detailPath: string }> {
  await menu(page, 'Appointments').click()
  await page.getByRole('button', { name: /Book (the first )?appointment/ }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Book appointment' })).toBeVisible()

  await dialog.getByLabel('Patient').fill(opts.patientName)
  await dialog.getByRole('list', { name: 'Matching patients' }).getByRole('button', { name: new RegExp(opts.patientName) }).click()
  await choose(dialog, 'Branch', opts.branch)
  await choose(dialog, 'Doctor', opts.doctor)
  await dialog.getByLabel('Date').fill(opts.date)

  const slots = dialog.getByRole('radio')
  await expect(slots.first()).toBeVisible()
  await slots.nth(opts.slotIndex ?? 0).click()

  if (opts.notes) {
    await dialog.getByLabel('Booking notes (optional)').fill(opts.notes)
  }

  const responsePromise = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/appointments') && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: 'Confirm booking' }).click()
  const response = await responsePromise
  expect(response.status()).toBe(201)
  const created = await response.json() as { id: string; appointmentNumber: string }
  const appointmentNumber = created.appointmentNumber
  const base = new URL(page.url()).pathname.match(/^\/c\/[0-9a-f-]+/)?.[0]
  expect(base).toBeTruthy()
  await expect(page.getByText(new RegExp(`Booked ${appointmentNumber}`)).first()).toBeVisible()
  await expect(dialog).toBeHidden()

  return { appointmentNumber, detailPath: `${base}/appointments/${created.id}` }
}

/** Extracts the Sunrise Family Clinic base path `/c/<id>` after signing in as a multi-clinic user. */
async function enterSunrise(page: Page) {
  await page.getByRole('link', { name: /Sunrise Family Clinic/ }).click()
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]+$/)
  return new URL(page.url()).pathname
}

test('receptionist books an appointment; phone is masked in the table and decrypted on detail', async ({ page }) => {
  const name = unique('Aarav')
  const digits = randomPhone()
  const date = futureWorkday(14)

  await signIn(page, demo('neha@sunrise.example'))
  await addPatient(page, name, digits)

  const { appointmentNumber, detailPath } = await bookAppointment(page, {
    patientName: name,
    branch: 'Erandwane',
    doctor: 'Dr. Asha Kulkarni',
    date,
    notes: 'Follow-up consultation',
  })

  const table = page.getByRole('table', { name: 'Appointments' })
  const row = table.getByRole('row').filter({ hasText: appointmentNumber })
  await expect(row).toContainText(name)
  await expect(row).toContainText(maskDigits(digits))
  await expect(row).toContainText('Pending approval')
  await expect(row).toContainText('Reception')
  await expect(page.getByRole('main')).not.toContainText(digits)
  await expect(page.getByRole('main')).not.toContainText(formatIndianPhone(digits))

  await row.getByRole('link', { name: appointmentNumber }).click()
  await expect(page).toHaveURL(new RegExp(`${detailPath.replaceAll('/', '\\/')}$`))
  await expect(page.getByRole('heading', { level: 1, name: appointmentNumber })).toBeVisible()
  await expect(page.getByRole('main')).toContainText(formatIndianPhone(digits))
  await expect(page.getByText('Full number access is logged.')).toBeVisible()
  await expect(page.getByText('Follow-up consultation')).toBeVisible()
  await expectAccessible(page)
})

test('doctor views own pending approval, suggests an alternative time, and admin approves the reschedule', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const name = unique('Diya')
  const digits = randomPhone()
  const date = futureWorkday(21)

  // Admin creates a booking for Dr. Vikram Rao (Baner); default staff rule creates PENDING_APPROVAL.
  await signIn(page, demo('asha@sunrise.example'))
  await addPatient(page, name, digits)
  const { appointmentNumber, detailPath } = await bookAppointment(page, {
    patientName: name,
    branch: 'Baner',
    doctor: 'Dr. Vikram Rao',
    date,
    notes: 'Skin check',
  })

  // Doctor signs into Sunrise, sees own pending approval, and suggests an alternative open slot.
  const doctor = await (await browser.newContext()).newPage()
  await signIn(doctor, demo('vikram@doctors.example'))
  await enterSunrise(doctor)
  await doctor.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Approvals/ }).click()
  await expect(doctor.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()

  const queue = doctor.getByRole('list', { name: 'Pending approval queue' })
  const item = queue.getByRole('listitem').filter({ hasText: appointmentNumber })
  await expect(item).toBeVisible()
  await expect(item).toContainText(name)
  await expect(item).toContainText(maskDigits(digits))
  await expect(item).not.toContainText(digits)
  await item.getByRole('button', { name: 'Suggest alternative' }).click()

  const suggestDialog = doctor.getByRole('dialog')
  await expect(suggestDialog.getByRole('heading', { name: 'Suggest alternative time' })).toBeVisible()
  const altSlots = suggestDialog.getByRole('radio')
  await expect(altSlots.first()).toBeVisible()
  await altSlots.first().click()
  await suggestDialog.getByLabel('Note (optional)').fill('Running late, please shift slot')
  await suggestDialog.getByRole('button', { name: 'Send alternative' }).click()
  await expect(doctor.getByText('Alternative time suggested')).toBeVisible()
  await expect(item).toHaveCount(0)

  // Admin reviews the pending reschedule and approves it.
  await page.goto(detailPath)
  await expect(page.getByRole('heading', { level: 1, name: appointmentNumber })).toBeVisible()
  await expect(page.getByText('Reschedule requested').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Reschedule requests' })).toBeVisible()
  await expect(page.getByText('Running late, please shift slot').first()).toBeVisible()

  await page.getByRole('button', { name: 'Approve reschedule' }).click()
  const approveDialog = page.getByRole('dialog')
  await expect(approveDialog.getByRole('heading', { name: 'Approve reschedule request?' })).toBeVisible()
  await approveDialog.getByLabel('Decision note (optional)').fill('Confirmed with patient')
  await approveDialog.getByRole('button', { name: 'Approve reschedule' }).click()

  await expect(page.getByText('Reschedule approved')).toBeVisible()
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Confirmed with patient').first()).toBeVisible()
  await doctor.close()
})

test('admin rejects a pending request with a reason and receptionist cancels a confirmed booking with a reason', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const rejectPatient = unique('Kabir')
  const rejectPhone = randomPhone()
  const rejectDate = futureWorkday(45)

  const cancelPatient = unique('Riya')
  const cancelPhone = randomPhone()
  const cancelDate = futureWorkday(48)

  await signIn(page, demo('neha@sunrise.example'))
  await addPatient(page, rejectPatient, rejectPhone)
  const toReject = await bookAppointment(page, {
    patientName: rejectPatient,
    branch: 'Erandwane',
    doctor: 'Dr. Asha Kulkarni',
    date: rejectDate,
  })

  await addPatient(page, cancelPatient, cancelPhone)
  const toCancel = await bookAppointment(page, {
    patientName: cancelPatient,
    branch: 'Erandwane',
    doctor: 'Dr. Asha Kulkarni',
    date: cancelDate,
  })

  // Admin rejects the first request with a required reason and approves the second booking.
  const admin = await (await browser.newContext()).newPage()
  await signIn(admin, demo('asha@sunrise.example'))
  await admin.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Approvals/ }).click()
  const queue = admin.getByRole('list', { name: 'Pending approval queue' })
  const rejectRow = queue.getByRole('listitem').filter({ hasText: toReject.appointmentNumber })
  await expect(rejectRow).toBeVisible()
  await rejectRow.getByRole('button', { name: 'Reject' }).click()

  const rejectDialog = admin.getByRole('dialog')
  await expect(rejectDialog.getByRole('heading', { name: 'Reject appointment?' })).toBeVisible()
  await rejectDialog.getByLabel('Reason (required)').fill('Doctor unavailable at requested hour')
  await rejectDialog.getByRole('button', { name: 'Reject appointment' }).click()
  await expect(admin.getByText('Appointment rejected')).toBeVisible()

  await admin.goto(toReject.detailPath)
  await expect(admin.getByText('Rejected', { exact: true }).first()).toBeVisible()
  await expect(admin.getByText('Doctor unavailable at requested hour').first()).toBeVisible()

  await admin.goto(toCancel.detailPath)
  await expect(admin.getByRole('heading', { level: 1, name: toCancel.appointmentNumber })).toBeVisible()
  await admin.getByRole('button', { name: 'Approve' }).click()
  await admin.getByRole('dialog').getByRole('button', { name: 'Approve appointment' }).click()
  await expect(admin.getByText('Appointment approved')).toBeVisible()
  await expect(admin.getByText('Confirmed', { exact: true }).first()).toBeVisible()
  await admin.close()

  // Receptionist cancels the confirmed booking with a required reason.
  await page.goto(toCancel.detailPath)
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()

  const cancelDialog = page.getByRole('dialog')
  await expect(cancelDialog.getByRole('heading', { name: 'Cancel appointment?' })).toBeVisible()
  await cancelDialog.getByLabel('Cancellation reason (required)').fill('Patient called to reschedule next month')
  await cancelDialog.getByRole('button', { name: 'Cancel appointment' }).click()

  await expect(page.getByText('Appointment cancelled')).toBeVisible()
  await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Cancellation record' })).toBeVisible()
  await expect(page.getByText('Patient called to reschedule next month').first()).toBeVisible()
})

test('calendar displays appointment numbers and statuses with zero patient names or phones', async ({ page }) => {
  const name = unique('ZoyaPrivacy')
  const digits = randomPhone()
  const date = futureWorkday(52)

  await signIn(page, demo('neha@sunrise.example'))
  const base = new URL(page.url()).pathname
  const clinicId = base.split('/')[2]
  await addPatient(page, name, digits)

  const active = await bookAppointment(page, {
    patientName: name,
    branch: 'Erandwane',
    doctor: 'Dr. Asha Kulkarni',
    date,
    slotIndex: 0,
  })
  const cancelled = await bookAppointment(page, {
    patientName: name,
    branch: 'Erandwane',
    doctor: 'Dr. Asha Kulkarni',
    date,
    slotIndex: 1,
  })

  await page.goto(cancelled.detailPath)
  await page.getByRole('button', { name: 'Cancel' }).click()
  const cancelDialog = page.getByRole('dialog')
  await cancelDialog.getByLabel('Cancellation reason (required)').fill('Test cancellation for calendar')
  await cancelDialog.getByRole('button', { name: 'Cancel appointment' }).click()
  await expect(page.getByText('Appointment cancelled')).toBeVisible()

  // Calendar List view hides cancelled until toggled on, and never reveals patient PII.
  await page.goto(`${base}/calendar?view=list&date=${date}`)
  const main = page.getByRole('main')
  await expect(main).toContainText(active.appointmentNumber)
  await expect(main).toContainText('Pending approval')
  await expect(main).not.toContainText(cancelled.appointmentNumber)
  await expect(main).not.toContainText(name)
  await expect(main).not.toContainText(digits)
  await expect(main).not.toContainText(maskDigits(digits))
  await expect(main).not.toContainText(formatIndianPhone(digits))

  await page.getByLabel('Cancelled').click()
  await expect(main).toContainText(cancelled.appointmentNumber)
  await expect(main).toContainText('Cancelled')
  await expect(main).not.toContainText(name)
  await expect(main).not.toContainText(digits)
  await expect(main).not.toContainText(maskDigits(digits))

  // Calendar Day dialog also shows appointment numbers & statuses with zero patient PII.
  await page.goto(`${base}/calendar?view=day&date=${date}&cancelled=1`)
  await main.getByRole('button', { name: /Dr\. Asha Kulkarni/ }).click()
  const details = page.getByRole('dialog')
  await expect(details).toContainText(active.appointmentNumber)
  await expect(details).toContainText(cancelled.appointmentNumber)
  await expect(details).toContainText('Pending approval')
  await expect(details).toContainText('Cancelled')
  await expect(details).not.toContainText(name)
  await expect(details).not.toContainText(digits)
  await expect(details).not.toContainText(maskDigits(digits))

  // Verify raw calendar API payload carries zero patient identifiers or phone numbers.
  const payload = await page.evaluate(async ({ id, day }) => {
    const { accessToken } = await (await fetch('/api/v1/auth/refresh', { method: 'POST' })).json()
    const res = await fetch(`/api/v1/calendar/day?date=${day}&includeCancelled=true`, {
      headers: { Authorization: `Bearer ${accessToken}`, 'X-Clinic-Id': id },
    })
    return res.text()
  }, { id: clinicId, day: date })

  expect(payload).toContain(active.appointmentNumber)
  expect(payload).toContain(cancelled.appointmentNumber)
  expect(payload).not.toContain(name)
  expect(payload).not.toContain(digits)
  expect(payload).not.toContain(maskDigits(digits))
  expect(payload).not.toContain('"patientId"')
  expect(payload).not.toContain('"patient"')
})

test('patient screen shows duplicate-phone warning and supports admin merge flow', async ({ page }) => {
  const survivorName = unique('Ananya')
  const duplicateName = unique('AnanyaDup')
  const digits = randomPhone()
  const date = futureWorkday(56)

  await signIn(page, demo('asha@sunrise.example'))
  const survivor = await addPatient(page, survivorName, digits)

  // Adding a second patient with the same phone triggers 409 DUPLICATE_PHONE warning.
  await menu(page, 'Patients').click()
  await page.getByRole('button', { name: /Add (the first )?patient/ }).first().click()
  const addDialog = page.getByRole('dialog')
  await addDialog.getByLabel('Full name').fill(duplicateName)
  await addDialog.getByLabel('Phone (optional)').fill(digits)
  await addDialog.getByRole('button', { name: 'Add patient' }).click()

  const warning = addDialog.getByRole('alert')
  await expect(warning).toContainText('A patient with this phone number already exists.')
  await expect(warning).toContainText(survivorName)
  await expect(warning).toContainText(maskDigits(digits))

  // Checking the override checkbox unlocks "Add patient anyway".
  await addDialog.getByLabel('Create a separate patient record with this duplicate phone number').click()
  await addDialog.getByRole('button', { name: 'Add patient anyway' }).click()
  await expect(page.getByRole('heading', { level: 1, name: duplicateName })).toBeVisible()
  const duplicatePath = new URL(page.url()).pathname

  // Book an appointment on the duplicate so we can confirm merge moves it to the survivor.
  const moved = await bookAppointment(page, {
    patientName: duplicateName,
    branch: 'Erandwane',
    doctor: 'Dr. Asha Kulkarni',
    date,
  })

  // Admin merges duplicate into survivor.
  await page.goto(duplicatePath)
  await page.getByRole('button', { name: 'Merge duplicate' }).click()
  const mergeDialog = page.getByRole('dialog')
  await expect(mergeDialog.getByRole('heading', { name: 'Merge duplicate patient' })).toBeVisible()
  await mergeDialog.getByLabel('Target (surviving) patient').fill(survivorName)
  await mergeDialog.getByRole('button', { name: new RegExp(`^${survivorName}`) }).click()
  await mergeDialog.getByLabel('Reason for merge (required)').fill('Duplicate registration with same phone')
  await mergeDialog.getByRole('button', { name: 'Merge permanently' }).click()

  await expect(page).toHaveURL(new RegExp(`${survivor.pathname.replaceAll('/', '\\/')}$`))
  await expect(page.getByText('1 duplicate patient record has been merged into this record.')).toBeVisible()
  await expect(page.getByRole('tabpanel', { name: 'Upcoming' })).toContainText(moved.appointmentNumber)

  // Merged duplicate displays banner linking back to the surviving record and hides edit/merge controls.
  await page.goto(duplicatePath)
  await expect(page.getByText(/This record was merged into/)).toBeVisible()
  await expect(page.getByRole('button', { name: /Edit patient|Deactivate|Merge duplicate/ })).toHaveCount(0)
  await page.getByRole('link', { name: 'the surviving patient record' }).click()
  await expect(page).toHaveURL(new RegExp(`${survivor.pathname.replaceAll('/', '\\/')}$`))
  await expect(page.getByRole('heading', { level: 1, name: survivorName })).toBeVisible()
})

for (const [device, viewport, dayOffset] of [
  ['phone', { width: 360, height: 740 }, 56],
  ['desktop', { width: 1280, height: 800 }, 63],
] as const) {
  test(`appointments, approvals, patients, and calendar fit a ${device} and pass axe-core checks`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize(viewport)
    await signIn(page, demo('asha@sunrise.example'))
    const base = new URL(page.url()).pathname
    const clinicId = base.split('/')[2]

    // Ensure at least one appointment exists so /appointments/:id can always be verified standalone.
    const existingId = await page.evaluate(async ({ id, day }) => {
      const { accessToken } = await (await fetch('/api/v1/auth/refresh', { method: 'POST' })).json()
      const headers = { Authorization: `Bearer ${accessToken}`, 'X-Clinic-Id': id, 'Content-Type': 'application/json' }
      const list = await (await fetch('/api/v1/appointments?pageSize=1', { headers })).json()
      if (list.items?.length) return list.items[0].id as string

      const branches = await (await fetch('/api/v1/clinic/branches', { headers })).json()
      const doctors = await (await fetch('/api/v1/doctors?pageSize=10', { headers })).json()
      const branch = branches.find((b: { isActive: boolean; name: string }) => b.isActive)
      const doctor = doctors.items.find((d: { isActive: boolean; branches: { id: string }[] }) =>
        d.isActive && d.branches.some((b) => b.id === branch.id))
      const avail = await (await fetch(
        `/api/v1/appointments/availability?doctorId=${doctor.id}&branchId=${branch.id}&from=${day}&to=${day}`,
        { headers },
      )).json()
      const slot = avail.days[0].slots[0]
      const patient = await (await fetch('/api/v1/clinic/patients', {
        method: 'POST',
        headers,
        body: JSON.stringify({ fullName: `Resp ${day}`, phone: null, isMinor: false }),
      })).json()
      const created = await (await fetch('/api/v1/appointments', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ patientId: patient.id, doctorId: doctor.id, branchId: branch.id, startsAt: slot.startsAt }),
      })).json()
      return created.id as string
    }, { id: clinicId, day: futureWorkday(dayOffset) })

    const paths = [
      ['/appointments', 'appointments'],
      ['/approvals', 'approvals'],
      [`/appointments/${existingId}`, 'appointment-detail'],
      ['/patients', 'patients'],
      [`/calendar?date=${futureWorkday(dayOffset)}`, 'calendar'],
    ] as const

    for (const [path, name] of paths) {
      await page.goto(base + path)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expectAccessible(page)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0)
      await page.screenshot({ path: `test-results/screens/${device}-phase3-${name}.png`, fullPage: true })
    }
  })
}
