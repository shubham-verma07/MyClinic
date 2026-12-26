import { act, renderHook } from '@testing-library/react'
import { useForm } from 'react-hook-form'
import { describe, expect, it } from 'vitest'
import { ApiError } from './api'
import { describeAudit } from './format'
import { changedValues, optionalEmail, phone, showApiError } from './forms'
import { homePath } from './session'
import type { ClinicAccess, Session } from './types'

it('sends only edited fields, and null for the ones that were cleared', () => {
  expect(changedValues({ city: true, name: true }, { name: 'New', city: '', state: 'Goa' })).toEqual({ name: 'New', city: null })
})

it('puts server messages beside their field and the rest on top', () => {
  const { result } = renderHook(() => {
    const form = useForm({ defaultValues: { phone: '' } })
    void form.formState.errors
    return form
  })
  act(() => showApiError(result.current, new ApiError(400, 'VALIDATION_FAILED', 'Some fields are invalid.', ['phone must be valid', 'slug is odd'])))
  expect(result.current.formState.errors.phone?.message).toBe('phone must be valid')
  expect(result.current.formState.errors.root?.message).toBe('slug is odd')
})

it.each(['', '98765 43210', '+91 98765-43210'])('accepts phone %j', (v) => expect(phone.safeParse(v).success).toBe(true))
it.each(['12345', 'phone'])('rejects phone %j', (v) => expect(phone.safeParse(v).success).toBe(false))
it('accepts a blank optional email but not a broken one', () => {
  expect(optionalEmail.safeParse('').success).toBe(true)
  expect(optionalEmail.safeParse('a@').success).toBe(false)
})

describe('describeAudit', () => {
  it('names the role change', () => {
    expect(describeAudit({ action: 'staff.updated', metadata: { name: 'Neha', rolesBefore: ['RECEPTIONIST'], rolesAfter: ['CLINIC_ADMIN'] } }))
      .toBe('changed Neha from Receptionist to Clinic admin')
  })
  it('shows an unknown action as it is', () => expect(describeAudit({ action: 'x.y', metadata: {} })).toBe('x.y'))
})

it('opens the right start page', () => {
  const session = (isSuperAdmin: boolean, ids: string[]) =>
    ({ user: { isSuperAdmin }, clinics: ids.map((id) => ({ id }) as ClinicAccess) }) as Session
  expect(homePath(session(true, ['a']))).toBe('/platform')
  expect(homePath(session(false, ['a']))).toBe('/c/a')
  expect(homePath(session(false, ['a', 'b']))).toBe('/clinics')
  expect(homePath(session(false, []))).toBe('/clinics')
})
