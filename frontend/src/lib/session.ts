import { QueryClient, useQuery } from '@tanstack/react-query'
import { useParams } from 'react-router'
import { api, ApiError, hasAccessToken, refreshAccess, setAccessToken, setSessionEndHandler } from './api'
import type { ClinicAccess, Permission, Session } from './types'

const SESSION_KEY = ['session']

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      // 4xx answers do not change on retry
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    },
  },
})

async function loadSession(): Promise<Session | null> {
  if (!hasAccessToken() && !(await refreshAccess())) return null
  return api<Session>('/auth/me')
}

const sessionQuery = { queryKey: SESSION_KEY, queryFn: loadSession, staleTime: 60_000 }

export const useSessionQuery = () => useQuery(sessionQuery)

/** For components below <RequireSession>, where a session always exists. */
export function useSession(): Session {
  const { data } = useSessionQuery()
  if (!data) throw new Error('useSession() needs a signed-in user')
  return data
}

/** Drops the previous person's cached data before the next one sees a page. */
const forgetData = () => queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] })

export async function startSession(accessToken: string): Promise<void> {
  await queryClient.cancelQueries()
  setAccessToken(accessToken)
  forgetData()
  await queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 })
}

export function endSession(): void {
  setAccessToken(null)
  queryClient.setQueryData(SESSION_KEY, null)
  forgetData()
}
setSessionEndHandler(endSession)

export async function signOut(): Promise<void> {
  await api('/auth/logout', { method: 'POST' })
  endSession()
}

export const refreshSession = () => queryClient.invalidateQueries({ queryKey: SESSION_KEY })

export interface CurrentClinic extends ClinicAccess {
  can: (permission: Permission) => boolean
}

/** The clinic in the URL. Hiding buttons with `can` is a courtesy; the API enforces the rule. */
export function useClinic(): CurrentClinic {
  const { clinicId } = useParams()
  const clinic = useSession().clinics.find((c) => c.id === clinicId)
  if (!clinic) throw new Error('useClinic() needs a clinic route')
  return { ...clinic, can: (permission) => clinic.permissions.includes(permission) }
}

export function homePath({ user, clinics }: Session): string {
  if (user.isSuperAdmin) return '/platform'
  return clinics.length === 1 ? `/c/${clinics[0].id}` : '/clinics'
}
