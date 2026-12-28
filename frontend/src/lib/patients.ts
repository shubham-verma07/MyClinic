import { phone } from './forms'

/** The API finds names by a part and numbers only as a whole, because numbers are stored encrypted. */
export function patientSearch(text: string): { search?: string; phone?: string } {
  const compact = text.replace(/[\s()-]/g, '')
  if (/^\+?\d+$/.test(compact)) return compact !== '' && phone.safeParse(compact).success ? { phone: compact } : {}
  return text.length >= 2 ? { search: text } : {}
}

/** A number that is still too short to look up */
export const isPartOfNumber = (text: string) => /^\+?[\d\s()-]+$/.test(text) && !patientSearch(text).phone
