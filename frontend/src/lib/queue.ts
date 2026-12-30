import { useEffect, useRef, useState } from 'react'

export type QueueStatus =
  | 'SCHEDULED'
  | 'CHECKED_IN'
  | 'WAITING'
  | 'CALLED'
  | 'IN_CONSULTATION'
  | 'COMPLETED'
  | 'SKIPPED'
  | 'CANCELLED'
  | 'NO_SHOW'

export type QueuePriority = 'NORMAL' | 'PRIORITY' | 'EMERGENCY'
export type QueueSessionStatus = 'OPEN' | 'PAUSED' | 'CLOSED'
export type TvDisplayTheme = 'CLINICAL_DARK' | 'CLINICAL_LIGHT'

export interface WaitEstimate {
  estimatedWaitMinutes: number
  estimateRange: [number, number]
  perPatientMinutes: number
  basis: 'OBSERVED' | 'CONFIGURED'
  sampleCount: number
  includesBreak: boolean
  outsideHours: boolean
  isEstimate: true
}

export interface QueueRow {
  id: string
  queueNumber: number
  queueLabel: string
  tokenCode: string
  status: QueueStatus
  statusNote: string | null
  priority: QueuePriority
  priorityReason: string | null
  manualOrderOffset: number
  consultationRoom: string | null
  sessionStatus: QueueSessionStatus
  recallCount: number
  lastRecalledAt: string | null
  hasTrackingLink: boolean
  version: number
  date: string
  position: number | null
  patientsAhead: number | null
  estimatedWaitMinutes: number | null
  estimatedWait: WaitEstimate | null
  waitingMinutes: number
  arrivalAt: string
  calledAt: string | null
  consultationStartedAt: string | null
  completedAt: string | null
  skippedAt: string | null
  cancelledAt: string | null
  noShowAt: string | null
  patient: { id: string; fullName: string; phoneMasked: string | null }
  branch: { id: string; name: string }
  doctor: { id: string; displayName: string; specialization: string | null }
  appointment: {
    id: string
    appointmentNumber: string
    isWalkIn: boolean
    startsAt: string
    endsAt: string
    status: string
    visitReason: string | null
  }
}

export interface QueueResponse {
  date: string
  timezone: string
  queuePriorityFirst: boolean
  lastUpdatedAt: string
  items: QueueRow[]
}

export interface QueueHistoryRow {
  id: string
  fromStatus: QueueStatus | null
  toStatus: QueueStatus
  action: string
  actorType: string
  actorName: string | null
  reason: string | null
  createdAt: string
}

export interface QueueSummaryBucket {
  total: number
  waiting: number
  called: number
  inConsultation: number
  completed: number
  skipped: number
  cancelled: number
  noShow: number
  walkIns: number
  booked: number
  averageWaitMinutes: number | null
  averageConsultationMinutes: number | null
}

export interface QueueSummaryResponse {
  date: string
  timezone: string
  generatedAt: string
  totals: QueueSummaryBucket
  byDoctor: (QueueSummaryBucket & { doctorId: string; displayName: string; specialization: string | null; branches: string[] })[]
  byBranch: (QueueSummaryBucket & { branchId: string; name: string })[]
  hourlyVolume: { hour: string; count: number }[]
}

export interface EligibleAppointmentRow {
  id: string
  appointmentNumber: string
  startsAt: string
  endsAt: string
  isWalkIn: boolean
  priority: QueuePriority
  patient: { id: string; fullName: string; phoneMasked: string | null }
  branch: { id: string; name: string }
  doctor: { id: string; displayName: string }
}

export interface QueueConfig {
  id: string | null
  branchId: string | null
  tokenPrefix: string
  numberPadding: number
  resetPolicy: 'DAILY' | 'NEVER'
  defaultConsultationMinutes: number
  useObservedDuration: boolean
  minObservedSamples: number
  operatingHoursStart: string
  operatingHoursEnd: string
  syncAppointmentOnComplete: boolean
  patientAccessEnabled: boolean
  tvShowNextCount: number
  tvShowDoctorNames: boolean
  tvAudioEnabled: boolean
  tvRotationSeconds: number
  tvTheme: TvDisplayTheme
  tvAnnouncementText: string | null
}

export interface QueueDoctorRoom {
  id: string
  branchId: string
  branchName: string
  doctorProfileId: string
  doctorName: string
  specialization: string | null
  consultationMinutes: number
  consultationRoom: string
  tokenPrefix: string | null
  isActive: boolean
}

export interface QueueDisplayTokenRow {
  id: string
  label: string
  branchId: string | null
  doctorProfileId: string | null
  isActive: boolean
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
  branch: { id: string; name: string } | null
  doctorProfile: { id: string; membership: { displayName: string } } | null
}

export interface QueueSettingsResponse {
  timezone: string
  effective: QueueConfig
  overrides: QueueConfig[]
  doctorRooms: QueueDoctorRoom[]
  displayTokens: QueueDisplayTokenRow[]
}

export interface PublicTrackingResponse {
  tokenCode: string
  status: QueueStatus
  sessionStatus: QueueSessionStatus
  recallCount: number
  lastRecalledAt: string | null
  currentServingToken: string | null
  patientsAhead: number
  position: number | null
  estimatedWait: WaitEstimate | null
  clinicName: string
  branchName: string
  doctorName: string
  doctorSpecialization: string | null
  consultationRoom: string | null
  date: string
  timezone: string
  lastUpdatedAt: string
}

export interface TvBoard {
  key: string
  branchName: string
  doctorName: string
  specialization: string | null
  consultationRoom: string | null
  sessionStatus: QueueSessionStatus
  current: {
    tokenCode: string
    status: string
    recallCount: number
    calledAt: string | null
    lastRecalledAt: string | null
  } | null
  upcoming: { tokenCode: string; priority: QueuePriority }[]
  waitingCount: number
}

export interface PublicDisplayResponse {
  clinicName: string
  branchName: string | null
  date: string
  timezone: string
  theme: TvDisplayTheme
  showDoctorNames: boolean
  audioEnabled: boolean
  rotationSeconds: number
  announcementText: string | null
  featured: TvBoard | null
  boards: TvBoard[]
  lastUpdatedAt: string
}

export type StreamState = 'live' | 'reconnecting' | 'polling'

/**
 * Subscribes to a server-sent event stream when available and notifies the caller to refetch.
 * Falls back gracefully to polling when EventSource cannot connect (multi-replica, auth proxy, etc.).
 */
export function useQueueStream(
  url: string | null,
  onEvent: (event: string) => void,
): StreamState {
  const [state, setState] = useState<StreamState>('polling')
  const callbackRef = useRef(onEvent)

  useEffect(() => {
    callbackRef.current = onEvent
  }, [onEvent])

  useEffect(() => {
    if (!url || typeof EventSource === 'undefined') {
      setState('polling')
      return
    }
    let closed = false
    let source: EventSource | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let attempt = 0

    const connect = () => {
      if (closed) return
      source = new EventSource(url)
      source.onopen = () => {
        if (closed) return
        attempt = 0
        setState('live')
      }
      source.onmessage = (evt) => {
        if (closed) return
        try {
          const parsed = JSON.parse(evt.data) as { event?: string }
          callbackRef.current(parsed.event ?? 'queue.updated')
        } catch {
          callbackRef.current('queue.updated')
        }
      }
      source.onerror = () => {
        if (closed) return
        source?.close()
        source = null
        attempt += 1
        setState(attempt >= 2 ? 'polling' : 'reconnecting')
        const delay = Math.min(15_000, 1500 * attempt)
        timer = setTimeout(connect, delay)
      }
    }

    connect()
    return () => {
      closed = true
      if (timer) clearTimeout(timer)
      source?.close()
    }
  }, [url])

  return state
}

export function formatMinutes(mins: number | null | undefined): string {
  if (mins === null || mins === undefined) return '—'
  if (mins <= 0) return '0 min'
  if (mins < 60) return `${mins} min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

export function queueStatusLabel(status: QueueStatus): string {
  switch (status) {
    case 'SCHEDULED': return 'Scheduled'
    case 'CHECKED_IN': return 'Checked in'
    case 'WAITING': return 'Waiting'
    case 'CALLED': return 'Called'
    case 'IN_CONSULTATION': return 'In consultation'
    case 'COMPLETED': return 'Completed'
    case 'SKIPPED': return 'Skipped'
    case 'CANCELLED': return 'Cancelled'
    case 'NO_SHOW': return 'No-show'
  }
}

export const QUEUE_STATUS_TONE: Record<QueueStatus, 'good' | 'waiting' | 'off' | 'alert'> = {
  SCHEDULED: 'off',
  CHECKED_IN: 'waiting',
  WAITING: 'waiting',
  CALLED: 'good',
  IN_CONSULTATION: 'good',
  COMPLETED: 'off',
  SKIPPED: 'waiting',
  CANCELLED: 'off',
  NO_SHOW: 'alert',
}
