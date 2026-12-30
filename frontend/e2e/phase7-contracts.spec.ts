import path from 'node:path'
import { expect, test } from '@playwright/test'
import { demo, expectAccessible, ROOT, signIn } from './helpers'

const SHOT_DIR = '/home/essence/.gemini/antigravity/brain/2f26df13-d341-48c3-b4cd-2dc6da05cc61/scratch'

test('Phase 7 end-to-end: Super Admin contracts/payments/GST/licenses & Clinic Admin Business & Service', async ({ browser, baseURL }) => {
  test.setTimeout(120_000)

  const superCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const recepCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const superPage = await superCtx.newPage()
  const adminPage = await adminCtx.newPage()
  const recepPage = await recepCtx.newPage()

  const consoleErrors: string[] = []
  for (const [label, p] of [['super', superPage], ['admin', adminPage], ['recep', recepPage]] as const) {
    p.on('pageerror', (err) => consoleErrors.push(`[${label}] ${err.message}`))
  }

  try {
    // 1. Clinic Admin API login to get clinicId
    const adminLogin = await adminPage.request.post(`${baseURL}/api/v1/auth/login`, { data: demo('asha@sunrise.example') })
    expect(adminLogin.status()).toBe(200)
    const adminJson = await adminLogin.json()
    const adminMe = await (await adminPage.request.get(`${baseURL}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${adminJson.accessToken}` },
    })).json()
    const clinicId = adminMe.clinics[0].id as string

    // 2. Receptionist RBAC check: cannot read clinic commercial billing
    const recepLogin = await recepPage.request.post(`${baseURL}/api/v1/auth/login`, { data: demo('neha@sunrise.example') })
    expect(recepLogin.status()).toBe(200)
    const recepJson = await recepLogin.json()
    expect((await recepPage.request.get(`${baseURL}/api/v1/clinic/contract`, {
      headers: { Authorization: `Bearer ${recepJson.accessToken}`, 'X-Clinic-Id': clinicId },
    })).status()).toBe(403)

    // 3. Super Admin sign-in via UI (uses MFA recovery code saved by setup.spec.ts)
    await signIn(superPage, ROOT)
    await superPage.goto('/platform/business')
    await expect(superPage.getByRole('heading', { name: 'Business overview' })).toBeVisible()

    // Seed seller profile, GST 18%, package, contract, approval, activation, manual payment verification, and invoice via UI/session API
    await superPage.goto('/platform/service-pricing')
    await expect(superPage.getByRole('heading', { name: 'Packages & GST settings' })).toBeVisible()
    await superPage.getByLabel('Legal business name').fill('DocDin HealthTech Pvt Ltd')
    await superPage.getByLabel('GSTIN').fill('27AAACD1234E1Z5')
    await superPage.getByLabel('Address').fill('Pune, Maharashtra')
    await superPage.getByRole('button', { name: 'Save seller profile' }).click()
    await expect(superPage.getByText('Seller profile saved.')).toBeVisible()
    await superPage.getByRole('button', { name: 'Save GST settings' }).click()
    await expect(superPage.getByText('Tax configuration saved.')).toBeVisible()

    // Create contract via UI dialog on /platform/contracts
    await superPage.goto('/platform/contracts')
    await expect(superPage.getByRole('heading', { name: 'Annual contracts' })).toBeVisible()
    await superPage.getByRole('button', { name: 'New contract' }).click()
    await superPage.getByLabel('Clinic', { exact: true }).click()
    await superPage.getByRole('option', { name: /Sunrise/i }).first().click()
    await superPage.getByLabel('Legal name').fill('Sunrise Family Clinic Pvt Ltd')
    await superPage.getByLabel('Billing address').fill('Kalyanpur, Pune')
    await superPage.getByLabel('Authorized representative').fill('Dr. Asha Kulkarni')
    await superPage.getByLabel('Contact phone').fill('+919800000001')
    await superPage.getByLabel('Contact email').fill('asha@sunrise.example')
    await superPage.getByRole('button', { name: 'Create draft' }).click()
    await expect(superPage.getByText('Draft contract created.')).toBeVisible()

    // Approve & Activate contract manually via UI
    await superPage.getByRole('button', { name: 'Approve' }).first().click()
    await expect(superPage.getByText('Contract approved.')).toBeVisible()
    await superPage.getByRole('button', { name: 'Activate' }).first().click()
    await expect(superPage.getByText('Contract activated and license issued.')).toBeVisible()
    await expectAccessible(superPage)
    await superPage.screenshot({ path: path.join(SHOT_DIR, 'phase7-platform-contracts.png') })

    // Record & verify a partial manual payment (₹10,000) via UI
    await superPage.goto('/platform/payments')
    await expect(superPage.getByRole('heading', { name: 'Payments & verification' })).toBeVisible()
    await superPage.getByRole('button', { name: 'Record manual payment' }).click()
    await superPage.getByLabel('Contract', { exact: true }).click()
    await superPage.getByRole('option', { name: /MC-CON-/i }).first().click()
    await superPage.getByLabel('Amount (INR)').fill('10000')
    await superPage.getByLabel('UTR / Transaction ref').fill('UTR99887766')
    await superPage.getByRole('button', { name: 'Save payment' }).click()
    await expect(superPage.getByText('Manual payment recorded as pending verification.')).toBeVisible()

    await superPage.getByRole('button', { name: 'Verify' }).first().click()
    await superPage.getByRole('button', { name: 'Confirm' }).click()
    await expect(superPage.getByText('Payment verified and immutable receipt generated.')).toBeVisible()

    // Issue invoice via UI
    await superPage.goto('/platform/invoices')
    await expect(superPage.getByRole('heading', { name: 'Invoices & receipts' })).toBeVisible()
    await superPage.getByRole('button', { name: 'Issue invoice' }).click()
    await superPage.getByLabel('Contract', { exact: true }).click()
    await superPage.getByRole('option', { name: /MC-CON-/i }).first().click()
    await superPage.getByRole('dialog').getByRole('button', { name: 'Issue invoice' }).click()
    await expect(superPage.getByText('Immutable invoice issued.')).toBeVisible()

    // Check Business Overview KPIs & screenshot
    await superPage.goto('/platform/business')
    await expect(superPage.getByRole('heading', { name: 'Business overview' })).toBeVisible()
    await expect(superPage.getByText('₹10,000').first()).toBeVisible()
    await expectAccessible(superPage)
    await superPage.screenshot({ path: path.join(SHOT_DIR, 'phase7-business-overview.png') })

    // Check Licenses page & screenshot
    await superPage.goto('/platform/licenses')
    await expect(superPage.getByRole('heading', { name: 'Clinic licenses' })).toBeVisible()
    await expect(superPage.getByText(/MC-LIC-/)).toBeVisible()
    await expectAccessible(superPage)
    await superPage.screenshot({ path: path.join(SHOT_DIR, 'phase7-licenses.png') })

    // Check Clinic Admin Business & Service view & tabs
    await adminPage.goto(`/c/${clinicId}/business`)
    await expect(adminPage.getByRole('heading', { name: 'Business & service' })).toBeVisible()
    await expect(adminPage.getByText(/MC-CON-/)).toBeVisible()
    await expectAccessible(adminPage)
    await adminPage.screenshot({ path: path.join(SHOT_DIR, 'phase7-clinic-business.png') })

    await adminPage.getByRole('tab', { name: 'Payments' }).click()
    await expect(adminPage.getByText('UTR99887766')).toBeVisible()
    await adminPage.getByRole('tab', { name: 'Invoices & receipts' }).click()
    await expect(adminPage.getByText(/MC-INV-/)).toBeVisible()
    await expect(adminPage.getByText(/MC-RCP-/)).toBeVisible()
    await adminPage.getByRole('tab', { name: 'License' }).click()
    await expect(adminPage.getByText(/MC-LIC-/)).toBeVisible()

    expect(consoleErrors).toEqual([])
  } finally {
    await Promise.all([superCtx.close(), adminCtx.close(), recepCtx.close()])
  }
})
