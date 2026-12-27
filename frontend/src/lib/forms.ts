import type { FieldValues, Path, UseFormReturn } from 'react-hook-form'
import { z } from 'zod'
import { ApiError } from './api'

export const requiredText = (label: string, max: number) =>
  z.string().trim().min(2, `Enter ${label}.`).max(max, `Use at most ${max} characters.`)
export const optionalText = (max: number) => z.string().trim().max(max, `Use at most ${max} characters.`)
export const email = z.string().trim().pipe(z.email('Enter an email address, for example name@clinic.in.'))
export const optionalEmail = z.union([z.literal(''), email])
export const phone = z.string().trim().refine(
  (v) => v === '' || /^(\+[1-9]\d{7,14}|[6-9]\d{9})$/.test(v.replace(/[\s()-]/g, '')),
  'Enter a 10-digit mobile number, or a full number starting with +.',
)
export const newPassword = z.string().min(12, 'Use at least 12 characters.').max(128, 'Use at most 128 characters.')
/** From an authenticator app, or a recovery code. */
export const code = z.string().trim().min(6, 'Enter the 6-digit code.')

/**
 * Only the fields that were edited, with blanks sent as null so the API clears them.
 * Read `form.formState.dirtyFields` during render: react-hook-form tracks it only then.
 */
export function changedValues(dirty: object, values: object): Record<string, unknown> {
  return blankToNull(Object.fromEntries(Object.entries(values).filter(([key]) => dirty[key as keyof typeof dirty])))
}

export const blankToNull = (values: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === '' ? null : value]))

/** Puts each server message beside its field; anything else goes to the top of the form. */
export function showApiError<T extends FieldValues>(form: UseFormReturn<T>, error: unknown): void {
  const other: string[] = []
  if (error instanceof ApiError) {
    for (const detail of error.details) {
      const field = detail.split(' ')[0]
      if (field in form.getValues()) form.setError(field as Path<T>, { message: detail })
      else other.push(detail)
    }
  }
  if (other.length > 0 || !(error instanceof ApiError) || error.details.length === 0) {
    form.setError('root', { message: other.join('. ') || (error instanceof Error ? error.message : 'Something went wrong. Try again.') })
  }
}
