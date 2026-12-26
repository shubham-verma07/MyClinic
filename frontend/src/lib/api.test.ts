import { beforeEach, expect, it, vi } from 'vitest'
import { api, ApiError, hasAccessToken, query, refreshAccess, setAccessToken, setSessionEndHandler } from './api'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const unauthorized = () => json(401, { error: { code: 'TOKEN_INVALID', message: 'Expired' } })
const headersOf = (call: unknown[]) => (call[1] as { headers: Record<string, string> }).headers

let server: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>
const ended = vi.fn()

beforeEach(() => {
  server = vi.fn()
  vi.stubGlobal('fetch', server)
  ended.mockClear()
  setSessionEndHandler(ended)
  setAccessToken('old')
})

it('sends the token and the clinic of this request', async () => {
  server.mockResolvedValue(json(200, {}))
  await api('/clinic/staff', { clinicId: 'c1' })
  expect(headersOf(server.mock.calls[0])).toMatchObject({ Authorization: 'Bearer old', 'X-Clinic-Id': 'c1' })
})

it('refreshes once for parallel requests, then repeats them with the new token', async () => {
  server.mockImplementation(async (url, init) => {
    if (url.endsWith('/auth/refresh')) return json(200, { accessToken: 'new' })
    return (init.headers as Record<string, string>).Authorization === 'Bearer new' ? json(200, { ok: true }) : unauthorized()
  })
  expect(await Promise.all([api('/a'), api('/b'), api('/c')])).toEqual([{ ok: true }, { ok: true }, { ok: true }])
  expect(server.mock.calls.filter(([url]) => url.endsWith('/auth/refresh'))).toHaveLength(1)
  expect(ended).not.toHaveBeenCalled()
})

it('ends the session when the refresh is refused', async () => {
  server.mockImplementation(async () => unauthorized())
  await expect(api('/a')).rejects.toMatchObject({ status: 401 })
  expect(ended).toHaveBeenCalledOnce()
  expect(hasAccessToken()).toBe(false)
})

it('does not treat an outage as a sign-out', async () => {
  server.mockResolvedValue(json(503, {}))
  await expect(refreshAccess()).rejects.toBeInstanceOf(ApiError)
  server.mockRejectedValue(new TypeError('network'))
  await expect(refreshAccess()).rejects.toMatchObject({ code: 'OFFLINE' })
  expect(hasAccessToken()).toBe(true)
})

it('does not refresh after a wrong password', async () => {
  setAccessToken(null)
  server.mockResolvedValue(json(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } }))
  await expect(api('/auth/login', { method: 'POST', body: {} })).rejects.toThrow('Email or password is incorrect.')
  expect(server).toHaveBeenCalledOnce()
})

it('leaves empty values out of query strings', () => {
  expect(query({ search: 'a&b', status: '', page: 2, x: undefined })).toBe('?search=a%26b&page=2')
  expect(query({ search: '' })).toBe('')
})
