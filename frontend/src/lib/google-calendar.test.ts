import { describe, expect, it } from 'vitest'
import {
  GOOGLE_STATUS_LABELS,
  isConnectedState,
  matchesSyncFilter,
  needsReconnectState,
} from './google-calendar'

describe('google-calendar helpers', () => {
  it('exposes user-facing labels for all required states', () => {
    expect(GOOGLE_STATUS_LABELS.NOT_CONNECTED).toBe('Not Connected')
    expect(GOOGLE_STATUS_LABELS.CONNECTING).toBe('Connecting')
    expect(GOOGLE_STATUS_LABELS.CONNECTED).toBe('Connected')
    expect(GOOGLE_STATUS_LABELS.SYNCING).toBe('Syncing')
    expect(GOOGLE_STATUS_LABELS.AUTH_EXPIRED).toBe('Authentication Expired')
    expect(GOOGLE_STATUS_LABELS.PERMISSION_REVOKED).toBe('Permission Revoked')
    expect(GOOGLE_STATUS_LABELS.ERROR).toBe('Sync Error')
  })

  it('classifies connected and reconnect states accurately', () => {
    expect(isConnectedState('CONNECTED')).toBe(true)
    expect(isConnectedState('SYNCING')).toBe(true)
    expect(isConnectedState('ERROR')).toBe(true)
    expect(isConnectedState('DISCONNECTED')).toBe(false)
    expect(needsReconnectState('AUTH_EXPIRED')).toBe(true)
    expect(needsReconnectState('PERMISSION_REVOKED')).toBe(true)
    expect(needsReconnectState('CONNECTED')).toBe(false)
  })

  it('filters sync status buckets including stale warnings', () => {
    expect(matchesSyncFilter('CONNECTED', 'CONNECTED', false)).toBe(true)
    expect(matchesSyncFilter('CONNECTED', 'CONNECTED', true)).toBe(false)
    expect(matchesSyncFilter('CONNECTED', 'ISSUE', true)).toBe(true)
    expect(matchesSyncFilter('AUTH_EXPIRED', 'ISSUE', false)).toBe(true)
    expect(matchesSyncFilter('NOT_CONNECTED', 'DISCONNECTED', false)).toBe(true)
    expect(matchesSyncFilter('DISCONNECTED', '', false)).toBe(true)
  })
})
