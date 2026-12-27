const name = 'DocDin'

/** The product as people see it. The API has its own copy for e-mails: backend/src/common/brand.ts. */
export const BRAND = { name, tagline: 'Doctor ka poora din, ek jagah.', admin: `${name} Admin` } as const

export const pageTitle = (page: string) => `${page} | ${name}`
