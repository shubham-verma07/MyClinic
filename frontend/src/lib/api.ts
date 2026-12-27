export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: string[]

  constructor(status: number, code: string, message: string, details: string[] = []) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

// In memory only: script injection cannot read it back from storage. A reload gets a
// new one through the HttpOnly refresh cookie.
let accessToken: string | null = null
let refreshing: Promise<boolean> | null = null
let onSessionEnd: () => void = () => {}

export const setAccessToken = (token: string | null) => { accessToken = token }
export const hasAccessToken = () => accessToken !== null
export const setSessionEndHandler = (handler: () => void) => { onSessionEnd = handler }

interface Options {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: object
  clinicId?: string
}

async function send(path: string, { method = 'GET', body, clinicId }: Options): Promise<Response> {
  const headers: Record<string, string> = {}
  if (body) headers['Content-Type'] = 'application/json'
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  if (clinicId) headers['X-Clinic-Id'] = clinicId
  try {
    return await fetch(`/api/v1${path}`, { method, headers, body: body && JSON.stringify(body) })
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Could not reach the server. Check your connection and try again.')
  }
}

async function toError(res: Response): Promise<ApiError> {
  const payload = await res.json().catch(() => null)
  const error = payload?.error
  return new ApiError(
    res.status, error?.code ?? 'ERROR', error?.message ?? 'The server did not respond properly. Try again in a minute.', error?.details,
  )
}

/** False means "not signed in". Outages throw instead, so they do not look like a sign-out. */
export function refreshAccess(): Promise<boolean> {
  refreshing ??= (async () => {
    const res = await send('/auth/refresh', { method: 'POST' })
    if (res.status === 401) {
      accessToken = null
      return false
    }
    if (!res.ok) throw await toError(res)
    accessToken = (await res.json()).accessToken
    return true
  })().finally(() => { refreshing = null })
  return refreshing
}

export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  const hadToken = accessToken !== null
  let res = await send(path, options)
  if (res.status === 401 && hadToken) {
    if (await refreshAccess()) res = await send(path, options)
    if (res.status === 401) {
      accessToken = null
      onSessionEnd()
    }
  }
  if (!res.ok) throw await toError(res)
  return (res.status === 204 ? undefined : await res.json()) as T
}

/** Builds a query string and leaves out empty values. */
export function query(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '')
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : ''
}
