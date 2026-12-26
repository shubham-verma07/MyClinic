import AxeBuilder from '@axe-core/playwright'
import { expect, type Browser, type Page } from '@playwright/test'

/** Accounts from .env.e2e and the demo seed. */
export const ROOT = { email: 'root@e2e.example', password: 'e2e root password' }
export const demo = (email: string) => ({ email, password: 'e2e demo password' })
export const PASSWORD = 'a long enough password'
export const unique = (name: string) => `${name} ${Math.random().toString(36).slice(2, 8)}`

export async function signIn(page: Page, who: { email: string; password: string }) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(who.email)
  await page.getByLabel('Password').fill(who.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/login/)
}

export async function takeLink(page: Page): Promise<string> {
  const link = await page.getByLabel('One-time link').inputValue()
  await page.getByRole('button', { name: 'Done' }).click()
  return link
}

/** Registers a clinic as Super Admin and returns the first admin's own signed-in page. */
export async function newClinic(root: Page, browser: Browser) {
  const name = unique('Clinic')
  const adminEmail = `${name.replace(' ', '-').toLowerCase()}@e2e.example`
  await root.goto('/platform/clinics')
  await root.getByRole('button', { name: 'Register clinic' }).click()
  await root.getByLabel('Clinic name').fill(name)
  await expect(root.getByLabel('Short name')).toHaveValue(name.toLowerCase().replace(' ', '-'))
  await root.getByLabel("First admin's name").fill('Meera Joshi')
  await root.getByLabel("First admin's email").fill(adminEmail)
  await root.getByRole('dialog').getByRole('button', { name: 'Register clinic' }).click()
  const admin = await acceptInvitation(browser, await takeLink(root))
  await expect(admin).toHaveURL(/\/c\/[0-9a-f-]+$/)
  return { name, adminEmail, admin }
}

export async function acceptInvitation(browser: Browser, link: string, password = PASSWORD): Promise<Page> {
  const page = await (await browser.newContext()).newPage()
  await page.goto(link)
  await page.getByLabel('New password').fill(password)
  await page.getByLabel('Repeat password').fill(password)
  await page.getByRole('button', { name: 'Join clinic' }).click()
  await expect(page).not.toHaveURL(/invite/)
  return page
}

export async function expectAccessible(page: Page) {
  await expect(page.locator('[aria-busy=true]')).toHaveCount(0)
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([])
}
