import { createHmac } from 'node:crypto'
import { chromium, expect, type FullConfig } from '@playwright/test'
import { expectAccessible, ROOT, saveRecoveryCodes } from './helpers'

/** RFC 6238, as an authenticator app computes it. */
function appCode(secret: string): string {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(counter).digest()
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/** The Super Admin's first sign-in: platform pages stay closed until two-step sign-in is on. */
export default async function setup({ projects: [{ use }] }: FullConfig) {
  const browser = await chromium.launch({ channel: use.channel })
  const page = await (await browser.newContext({ baseURL: use.baseURL })).newPage()
  await page.goto('/login')
  await page.getByLabel('Email').fill(ROOT.email)
  await page.getByLabel('Password').fill(ROOT.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'My account' }).or(page.getByLabel('Code'))).toBeVisible()
  if (await page.getByLabel('Code').isVisible()) return browser.close() // set up by an earlier run on a kept stack

  await page.goto('/platform/clinics')
  await expect(page).toHaveURL(/account/)
  await page.getByLabel('Your password').fill(ROOT.password)
  await page.getByRole('button', { name: 'Turn on' }).click()
  await expect(page.getByAltText(/QR code/)).toBeVisible()
  await page.getByLabel('Code from the app').fill(appCode(await page.getByTestId('mfa-secret').innerText()))
  await page.getByRole('button', { name: 'Confirm' }).click()
  const codes = page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')
  await expect(codes).toHaveCount(10)
  saveRecoveryCodes(await codes.allInnerTexts())
  await page.getByRole('button', { name: 'I have saved them' }).click()
  await expect(page.getByText('Two-step sign-in is on. To turn it off')).toBeVisible()
  await expectAccessible(page)
  await page.goto('/platform')
  await expect(page).toHaveURL(/platform/)
  await browser.close()
}
