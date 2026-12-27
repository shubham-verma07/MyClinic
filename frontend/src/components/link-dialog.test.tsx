import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { LinkDialog } from './common'

const show = (link: object) =>
  render(<LinkDialog issued={{ kind: 'invitation', person: 'Neha', link: { expiresAt: '2027-01-02T10:00:00Z', ...link } }} onClose={() => {}} />)

it('shows the link while there is no e-mail provider', () => {
  show({ url: 'https://x.example/invite#token=abc' })
  expect(screen.getByLabelText('One-time link')).toHaveProperty('value', 'https://x.example/invite#token=abc')
})
it('names the address and offers no link once it was e-mailed', () => {
  show({ emailedTo: 'neha@clinic.example' })
  expect(screen.getByText(/We sent a link to neha@clinic.example/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull()
})
it('says so when sending failed', () => {
  show({ emailedTo: null })
  expect(screen.getByText(/could not be sent/)).toBeTruthy()
})
