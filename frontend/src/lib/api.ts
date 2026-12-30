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
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** A Blob goes out as it is, everything else as JSON */
  body?: object
  clinicId?: string
  headers?: Record<string, string>
}

async function send(path: string, { method = 'GET', body, clinicId, headers: extraHeaders }: Options): Promise<Response> {
  const headers: Record<string, string> = { ...extraHeaders }
  if (body) headers['Content-Type'] = body instanceof Blob ? body.type : 'application/json'
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  if (clinicId) headers['X-Clinic-Id'] = clinicId
  try {
    return await fetch(`/api/v1${path}`, { method, headers, body: body instanceof Blob ? body : body && JSON.stringify(body) })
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

async function request(path: string, options: Options): Promise<Response> {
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
  return res
}

export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  const res = await request(path, options)
  return (res.status === 204 ? undefined : await res.json()) as T
}

/** Downloads an authenticated binary file (PDF/CSV) using the in-memory access token. */
export async function apiBlob(path: string, options: Options = {}): Promise<Blob> {
  return (await request(path, options)).blob()
}

/** An image behind sign-in, as a data: URL. The content security policy allows no blob: images. */
export async function apiImage(path: string, options: Options): Promise<string> {
  const blob = await (await request(path, options)).blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('The picture could not be read.'))
    reader.readAsDataURL(blob)
  })
}

/** Builds a query string and leaves out empty values. */
export function query(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '')
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : ''
}
