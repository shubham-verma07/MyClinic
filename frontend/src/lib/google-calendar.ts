import type {
  CalendarCancelPolicy,
  CalendarConflictStatus,
  CalendarEventPrivacy,
  CalendarJobStatus,
  CalendarUnavailablePolicy,
  GoogleIntegrationState,
} from './types'

export const GOOGLE_STATUS_LABELS: Record<GoogleIntegrationState, string> = {
  NOT_CONNECTED: 'Not Connected',
  PENDING: 'Connecting',
  CONNECTING: 'Connecting',
  CONNECTED: 'Connected',
  SYNCING: 'Syncing',
  AUTH_EXPIRED: 'Authentication Expired',
  PERMISSION_REVOKED: 'Permission Revoked',
  ERROR: 'Sync Error',
  DISCONNECTED: 'Not Connected',
}

export const GOOGLE_STATUS_TONES: Record<GoogleIntegrationState, string> = {
  NOT_CONNECTED: 'bg-muted text-muted-foreground',
  PENDING: 'bg-pending text-pending-foreground',
  CONNECTING: 'bg-pending text-pending-foreground',
  CONNECTED: 'bg-ok text-ok-foreground',
  SYNCING: 'bg-ok text-ok-foreground',
  AUTH_EXPIRED: 'bg-alert text-alert-foreground',
  PERMISSION_REVOKED: 'bg-alert text-alert-foreground',
  ERROR: 'bg-alert text-alert-foreground',
  DISCONNECTED: 'bg-muted text-muted-foreground',
}

export const PRIVACY_MODE_LABELS: Record<CalendarEventPrivacy, string> = {
  REFERENCE_ONLY: 'Reference only (no patient details)',
  INCLUDE_TYPE: 'Include appointment type (no patient name)',
  INCLUDE_PATIENT_FIRST_NAME: 'Include patient first name only',
}

export const CANCEL_POLICY_LABELS: Record<CalendarCancelPolicy, string> = {
  DELETE: 'Delete Google Calendar event',
  MARK_CANCELLED: 'Keep event and mark as [Cancelled]',
}

export const UNAVAILABLE_POLICY_LABELS: Record<CalendarUnavailablePolicy, string> = {
  WARN: 'Warn staff when sync is stale or unavailable',
  BLOCK: 'Pause new bookings when sync is stale or unavailable',
}

export const CONFLICT_STATUS_LABELS: Record<CalendarConflictStatus, string> = {
  OPEN: 'Open',
  RESOLVED: 'Resolved',
  DISMISSED: 'Dismissed',
}

export const CONFLICT_STATUS_TONES: Record<CalendarConflictStatus, string> = {
  OPEN: 'bg-alert text-alert-foreground',
  RESOLVED: 'bg-ok text-ok-foreground',
  DISMISSED: 'bg-secondary text-secondary-foreground',
}

export const JOB_STATUS_LABELS: Record<CalendarJobStatus, string> = {
  QUEUED: 'Queued',
  PROCESSING: 'Processing',
  COMPLETED: 'Completed',
  FAILED: 'Retrying',
  DEAD: 'Failed',
}

export const JOB_STATUS_TONES: Record<CalendarJobStatus, string> = {
  QUEUED: 'bg-secondary text-secondary-foreground',
  PROCESSING: 'bg-pending text-pending-foreground',
  COMPLETED: 'bg-ok text-ok-foreground',
  FAILED: 'bg-pending text-pending-foreground',
  DEAD: 'bg-alert text-alert-foreground',
}

export const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: 'Google authorization was cancelled before granting access.',
  insufficient_scope: 'Please grant Google Calendar event access so DocDin can sync appointments.',
  invalid_state: 'Your sign-in session expired. Please try connecting again.',
  csrf_check_failed: 'Security check failed for the Google callback. Please try again from this browser.',
  missing_refresh_token: 'Google did not provide offline access. Please reconnect and approve consent.',
  token_exchange_failed: 'Could not exchange the authorization code with Google. Check server OAuth settings.',
  profile_fetch_failed: 'Connected to Google, but reading your account details failed. Please try again.',
  not_configured: 'Google Calendar OAuth credentials are not configured on this server.',
  state_unavailable: 'Temporary state storage is unavailable. Please try again shortly.',
}

export function isConnectedState(status: GoogleIntegrationState): boolean {
  return status === 'CONNECTED' || status === 'SYNCING' || status === 'ERROR'
}

export function needsReconnectState(status: GoogleIntegrationState): boolean {
  return status === 'AUTH_EXPIRED' || status === 'PERMISSION_REVOKED'
}

export function matchesSyncFilter(
  status: GoogleIntegrationState | undefined,
  filter: string,
  isStale = false,
): boolean {
  if (!filter) return true
  const s = status ?? 'NOT_CONNECTED'
  if (filter === 'CONNECTED') return (s === 'CONNECTED' || s === 'SYNCING') && !isStale
  if (filter === 'ISSUE') return s === 'ERROR' || s === 'AUTH_EXPIRED' || s === 'PERMISSION_REVOKED' || isStale
  if (filter === 'DISCONNECTED') return s === 'NOT_CONNECTED' || s === 'DISCONNECTED' || s === 'PENDING'
  return true
}
