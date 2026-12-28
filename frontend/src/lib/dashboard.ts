import { useQuery } from '@tanstack/react-query'
import { conflictsQuery } from '@/components/leave'
import { api } from './api'
import { formatDate } from './format'
import { useClinic } from './session'
import type { ClinicListItem, Page } from './types'

export interface PlatformDashboard {
  activeClinics: number
  suspendedClinics: number
  newClinics30d: number
  /** People with access, over all clinics */
  activeStaff: number
  /** Open ones only */
  branches: number
  clinicsWithoutAdmin: { id: string; name: string; createdAt: string }[]
}
/** The server names at most this many clinics without an admin. */
export const WITHOUT_ADMIN_LIMIT = 10

export interface ClinicDashboard {
  activeBranches: number
  activeStaff: number
  doctors: number
  receptionists: number
  admins: number
  pendingInvitations: number
  pendingLeaves: number
  pendingScheduleRequests: number
  profileComplete: boolean
}

export const platformDashboardQuery = { queryKey: ['platform-dashboard'], queryFn: () => api<PlatformDashboard>('/platform/dashboard') }
export const pausedClinicsQuery = { queryKey: ['platform-clinics', 'suspended'], queryFn: () => api<Page<ClinicListItem>>('/platform/clinics?status=SUSPENDED&pageSize=10') }
export const clinicDashboardQuery = (clinicId: string) => ({
  queryKey: ['clinic', clinicId, 'dashboard'], queryFn: () => api<ClinicDashboard>('/clinic/dashboard', { clinicId }),
})

/** Something that waits for the person who is signed in. */
export interface Notice { id: string; title: string; text?: string; to: string; action: string }
export interface Notices { items: Notice[]; total: number; /** The server may know of more */ more?: boolean; isPending: boolean; error: Error | null; refetch: () => void }

export function usePlatformNotices(): Notices {
  const dashboard = useQuery(platformDashboardQuery)
  const paused = useQuery(pausedClinicsQuery)
  const withoutAdmin = dashboard.data?.clinicsWithoutAdmin ?? []
  return {
    items: [
      ...withoutAdmin.map((c) => ({ id: c.id, title: c.name, text: `No admin yet. Added ${formatDate(c.createdAt)}`, to: `/platform/clinics/${c.id}`, action: 'Check invitation' })),
      ...(paused.data?.items ?? []).map((c) => ({ id: c.id, title: c.name, text: 'Paused. Its staff cannot open it', to: `/platform/clinics/${c.id}`, action: 'Review' })),
    ],
    total: withoutAdmin.length + (paused.data?.total ?? 0), more: withoutAdmin.length === WITHOUT_ADMIN_LIMIT,
    isPending: dashboard.isPending || paused.isPending, error: dashboard.error ?? paused.error,
    refetch: () => { void dashboard.refetch(); void paused.refetch() },
  }
}

export function useClinicNotices(): Notices {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const dashboard = useQuery(clinicDashboardQuery(clinic.id))
  const seesAll = clinic.can('doctor:read-all')
  const conflicts = useQuery({ ...conflictsQuery(clinic.id), enabled: seesAll })
  const d = dashboard.data
  const requests = d && clinic.can('schedule:approve') ? d.pendingLeaves + d.pendingScheduleRequests : 0
  const invitations = d && clinic.can('staff:manage') ? d.pendingInvitations : 0
  const moves = conflicts.data?.total ?? 0
  const items = [
    requests > 0 && { id: 'requests', title: requests === 1 ? '1 request from a doctor is waiting' : `${requests} requests from doctors are waiting`, to: `${base}/leave`, action: 'Decide' },
    moves > 0 && { id: 'moves', title: moves === 1 ? '1 appointment no longer fits the doctor’s hours' : `${moves} appointments no longer fit the doctors’ hours`, to: `${base}/leave`, action: 'See them' },
    invitations > 0 && { id: 'invitations', title: invitations === 1 ? '1 person has not accepted their invitation' : `${invitations} people have not accepted their invitations`, to: `${base}/staff?status=INVITED`, action: 'See who' },
  ].filter((i) => i !== false)
  return {
    items, total: items.length, isPending: dashboard.isPending || (seesAll && conflicts.isPending), error: dashboard.error ?? conflicts.error,
    refetch: () => { void dashboard.refetch(); if (seesAll) void conflicts.refetch() },
  }
}
