import { expect, it } from 'vitest'
import { isPartOfNumber, patientSearch } from './patients'

it('searches names by a part and numbers only when complete', () => {
  expect(patientSearch('Me')).toEqual({ search: 'Me' })
  expect(patientSearch('M')).toEqual({})
  expect(patientSearch('98765 43210')).toEqual({ phone: '9876543210' })
  expect(patientSearch('+91 98765-43210')).toEqual({ phone: '+919876543210' })
  expect(patientSearch('98765')).toEqual({})
  expect([isPartOfNumber('98765'), isPartOfNumber('9876543210'), isPartOfNumber('Meera'), isPartOfNumber('')]).toEqual([true, false, false, false])
})
