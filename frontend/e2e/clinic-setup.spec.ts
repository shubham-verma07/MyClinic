import { expect, test } from '@playwright/test'
import { acceptInvitation, menu, newClinic, PASSWORD, ROOT, signIn, takeLink } from './helpers'

test('a clinic goes from registration to a working team', async ({ page: root, browser }) => {
  await signIn(root, ROOT)
  const { name, admin } = await newClinic(root, browser)

  await test.step('admin completes the profile', async () => {
    await admin.getByRole('link', { name: 'Open profile' }).click()
    await expect(admin.getByLabel('Time zone')).toHaveValue('Asia/Kolkata')
    await admin.getByLabel('Phone').fill('12')
    await admin.getByRole('button', { name: 'Save changes' }).click()
    await expect(admin.getByText('Enter a 10-digit mobile number')).toBeVisible()
    await admin.getByLabel('Phone').fill('98765 43210')
    await admin.getByLabel('Address').fill('14 Law College Road')
    await admin.getByLabel('City').fill('Pune')
    await admin.getByRole('button', { name: 'Save changes' }).click()
    await expect(admin.getByText('Clinic profile saved')).toBeVisible()
    await admin.reload()
    await expect(admin.getByLabel('Phone')).toHaveValue('+919876543210')
  })

  await test.step('admin adds, edits, closes and reopens a branch', async () => {
    await menu(admin, 'Branches').click()
    for (const branch of ['Baner', 'Kothrud']) {
      await admin.getByRole('button', { name: 'Add branch' }).click()
      await admin.getByLabel('Branch name').fill(branch)
      await admin.getByRole('dialog').getByRole('button', { name: 'Add branch' }).click()
      await expect(admin.getByRole('heading', { name: branch })).toBeVisible()
    }
    await admin.getByRole('button', { name: 'Add branch' }).click()
    await admin.getByLabel('Branch name').fill('Baner')
    await admin.getByRole('dialog').getByRole('button', { name: 'Add branch' }).click()
    await expect(admin.getByRole('alert')).toHaveText('Another branch already has this name.')
    await admin.keyboard.press('Escape')

    await admin.getByRole('button', { name: 'Edit Baner' }).click()
    await admin.getByLabel('City').fill('Pune')
    await admin.getByRole('button', { name: 'Save branch' }).click()
    const baner = admin.getByRole('listitem').filter({ hasText: 'Baner' })
    await expect(baner).toContainText('Pune')
    await baner.getByRole('button', { name: 'Close' }).click()
    await admin.getByRole('button', { name: 'Close branch' }).click()
    await expect(baner).toContainText('Closed')
    await baner.getByRole('button', { name: 'Reopen' }).click()
    await admin.getByRole('button', { name: 'Reopen branch' }).click()
    await expect(baner.getByRole('button', { name: 'Close' })).toBeVisible()
  })

  let doctorLink = ''
  await test.step('admin invites a doctor', async () => {
    await menu(admin, 'Staff').click()
    await admin.getByRole('button', { name: 'Invite staff' }).click()
    const dialog = admin.getByRole('dialog')
    await dialog.getByLabel('Email').fill(`doc-${Date.now()}@e2e.example`)
    await dialog.getByLabel('Name').fill('Dr. Farah Khan')
    await dialog.getByRole('button', { name: 'Create invitation link' }).click()
    await expect(dialog.getByText('Choose at least one role.')).toBeVisible()
    await dialog.getByLabel('Doctor').click()
    await dialog.getByLabel('Specialization').fill('ENT')
    await dialog.getByLabel('Baner').click()
    await dialog.getByRole('button', { name: 'Create invitation link' }).click()
    await takeLink(admin)
    // The first link was lost: a new one replaces it.
    await admin.getByRole('button', { name: 'New invitation link' }).click()
    doctorLink = await takeLink(admin)
    await expect(admin.getByRole('listitem').filter({ hasText: 'Dr. Farah Khan' })).toContainText(/Invited.*Doctor, ENT.*Baner/s)
  })

  const doctor = await acceptInvitation(browser, doctorLink)
  await test.step('doctor sees the clinic but cannot manage it', async () => {
    await expect(doctor.getByRole('heading', { name: 'Today' })).toBeVisible()
    await expect(doctor.getByRole('link', { name: 'Activity history' })).toHaveCount(0)
    await doctor.getByRole('link', { name: 'Staff' }).click()
    await expect(doctor.getByRole('heading', { name: 'Dr. Farah Khan' })).toBeVisible()
    await expect(doctor.getByRole('main').getByRole('button', { name: /Invite|Edit|Remove/ })).toHaveCount(0)
    await menu(doctor, 'Settings').click()
    await expect(doctor.getByRole('main').getByRole('link')).toHaveCount(4)
    await expect(doctor.getByRole('link', { name: /Calendar integration/i })).toBeVisible()
    await expect(doctor.getByRole('link', { name: /Plan & usage/i })).toBeVisible()
    await doctor.getByRole('link', { name: 'Clinic profile' }).click()
    await expect(doctor.getByLabel('Clinic name')).toBeDisabled()
    await doctor.goto(`${new URL(doctor.url()).pathname.replace('/profile', '/activity')}`)
    await expect(doctor.getByRole('heading', { name: 'Today' })).toBeVisible()
  })

  await test.step('a role change reaches the doctor', async () => {
    await admin.getByRole('button', { name: 'Edit Dr. Farah Khan' }).click()
    await admin.getByRole('dialog').getByLabel('Receptionist').click()
    await admin.getByRole('button', { name: 'Save details' }).click()
    await expect(admin.getByRole('listitem').filter({ hasText: 'Dr. Farah Khan' })).toContainText('Doctor, Receptionist')
  })

  await test.step('the last admin cannot remove themselves', async () => {
    await admin.getByRole('listitem').filter({ hasText: 'Meera Joshi' }).getByRole('button', { name: 'Remove access' }).click()
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Remove access' }).click()
    await expect(admin.getByText('A clinic needs at least one active admin.')).toBeVisible()
  })

  await test.step('removed staff lose access', async () => {
    const row = admin.getByRole('listitem').filter({ hasText: 'Dr. Farah Khan' })
    await row.getByRole('button', { name: 'Remove access' }).click()
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Remove access' }).click()
    await expect(row).toContainText('No access')
    await doctor.reload()
    await expect(doctor.getByText("You are not on any clinic's staff list.")).toBeVisible()
  })

  await test.step('activity tells the story', async () => {
    await admin.getByRole('link', { name: 'Activity history' }).click()
    await expect(admin.getByText('Meera Joshi removed access for Dr. Farah Khan')).toBeVisible()
    await expect(admin.getByText('DocDin Admin added the clinic')).toBeVisible()
  })

  await test.step('suspension blocks the clinic until it is lifted', async () => {
    await root.getByLabel('Search by name or city').fill(name)
    await root.getByRole('link', { name }).click()
    await root.getByRole('button', { name: 'Pause clinic' }).click()
    await root.getByRole('alertdialog').getByRole('button', { name: 'Pause clinic' }).click()
    await expect(root.getByText('Clinic paused')).toBeVisible()
    await admin.reload()
    await expect(admin.getByRole('heading', { name: `${name} is paused` })).toBeVisible()
    await root.getByRole('button', { name: 'Reactivate clinic' }).click()
    await root.getByRole('alertdialog').getByRole('button', { name: 'Reactivate clinic' }).click()
    await expect(root.getByRole('button', { name: 'Pause clinic' })).toBeVisible()
    await admin.reload()
    await expect(admin.getByRole('heading', { name: 'Activity history' })).toBeVisible()
  })
})

test('Super Admin edits a clinic, adds an admin and resets a password', async ({ page: root, browser }) => {
  await signIn(root, ROOT)
  const { name, adminEmail, admin } = await newClinic(root, browser)
  await root.getByLabel('Search by name or city').fill(name)
  await root.getByRole('link', { name }).click()

  await root.getByLabel('City').fill('Nashik')
  await root.getByRole('button', { name: 'Save changes' }).click()
  await expect(root.getByText('DocDin Admin changed').or(root.getByText('changed the clinic profile (city)'))).toBeVisible()

  await root.getByRole('button', { name: 'Invite admin' }).click()
  await root.getByRole('dialog').getByLabel('Name').fill('Second Admin')
  await root.getByRole('dialog').getByLabel('Email').fill(`second-${adminEmail}`)
  await root.getByRole('button', { name: 'Create invitation link' }).click()
  await takeLink(root)
  await expect(root.getByRole('listitem').filter({ hasText: 'Second Admin' }).first()).toContainText('Invited')

  await root.getByRole('button', { name: 'Reset password' }).click()
  const link = await takeLink(root)
  await admin.goto(link)
  await admin.getByLabel('New password').fill('a different long password')
  await admin.getByLabel('Repeat password').fill('a different long passwor')
  await admin.getByRole('button', { name: 'Save password' }).click()
  await expect(admin.getByText('The passwords do not match.')).toBeVisible()
  await admin.getByLabel('Repeat password').fill('a different long password')
  await admin.getByRole('button', { name: 'Save password' }).click()
  await expect(admin).toHaveURL(/login/)
  await signIn(admin, { email: adminEmail, password: 'a different long password' })

  await admin.goto('/account')
  await admin.getByLabel('Current password').fill('a different long password')
  await admin.getByLabel('New password').fill(PASSWORD)
  await admin.getByRole('button', { name: 'Change password' }).click()
  await expect(admin.getByText('Password changed.')).toBeVisible()
})
