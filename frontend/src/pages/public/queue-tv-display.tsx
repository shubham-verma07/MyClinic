import { useQuery } from '@tanstack/react-query'
import { DoorOpen, Maximize2, Minimize2, Radio, Volume2, VolumeX, WifiOff } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { Mark } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { pageTitle } from '@/lib/brand'
import { TIMING } from '@/lib/motion'
import { useQueueStream, type PublicDisplayResponse } from '@/lib/queue'
import { cn } from '@/lib/utils'

function playChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(660, ctx.currentTime)
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.14)
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.46)
    osc.onended = () => { void ctx.close() }
  } catch {
    // Browser autoplay or audio restriction — silently ignore.
  }
}

export function QueueTvDisplayPage() {
  const { token = '' } = useParams()
  const [clock, setClock] = useState(() => new Date())
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [audioUnlocked, setAudioUnlocked] = useState(false)
  const lastAnnouncedRef = useRef<string>('')

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const query = useQuery({
    queryKey: ['public-queue-display', token],
    enabled: token.length >= 16,
    refetchInterval: 5_000,
    retry: 1,
    queryFn: () => api<PublicDisplayResponse>(`/public/queue/display/${encodeURIComponent(token)}`),
  })

  const onStreamEvent = useCallback(() => {
    void query.refetch()
  }, [query])

  const streamState = useQueueStream(
    token.length >= 16 ? `/api/v1/public/queue/display/${encodeURIComponent(token)}/stream` : null,
    onStreamEvent,
  )

  const featured = query.data?.featured ?? null
  const audioAllowed = Boolean(query.data?.audioEnabled)

  // Optional audio announcement ONLY when enabled in Queue Settings AND unlocked on the TV device.
  useEffect(() => {
    if (!audioAllowed || !audioUnlocked || !featured?.current) return
    const key = `${featured.current.tokenCode}:${featured.current.recallCount}:${featured.current.lastRecalledAt ?? featured.current.calledAt ?? ''}`
    if (lastAnnouncedRef.current === key) return
    lastAnnouncedRef.current = key
    playChime()
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel()
        const roomSuffix = featured.consultationRoom ? `, please proceed to ${featured.consultationRoom}` : ''
        const utter = new SpeechSynthesisUtterance(`Token ${featured.current.tokenCode}${roomSuffix}`)
        utter.lang = 'en-IN'
        utter.rate = 0.92
        window.speechSynthesis.speak(utter)
      } catch {
        // Ignore unavailable TTS engines.
      }
    }
  }, [audioAllowed, audioUnlocked, featured])

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.()
    } else {
      void document.exitFullscreen?.()
    }
  }

  const isLight = query.data?.theme === 'CLINICAL_LIGHT'
  const timezone = query.data?.timezone ?? 'Asia/Kolkata'
  const formattedTime = new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(clock)
  const formattedDate = new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(clock)

  return (
    <main
      className={cn(
        'flex min-h-svh flex-col transition-colors',
        isLight ? 'bg-background text-foreground' : 'bg-navy text-navy-foreground',
      )}
    >
      <title>{pageTitle(query.data ? `${query.data.clinicName} — Queue Display` : 'Queue Display')}</title>

      <header
        className={cn(
          'flex flex-wrap items-center justify-between gap-4 border-b px-6 py-4 lg:px-10',
          isLight ? 'border-border bg-card' : 'border-white/12 bg-navy-surface/80',
        )}
      >
        <div className="flex min-w-0 items-center gap-3.5">
          <Mark />
          <div className="min-w-0">
            <h1 className="truncate font-heading text-xl font-bold sm:text-2xl">
              {query.data?.clinicName ?? 'Clinic Queue Display'}
            </h1>
            <p className={cn('text-sm', isLight ? 'text-muted-foreground' : 'text-navy-muted')}>
              {query.data?.branchName ? `${query.data.branchName} · ` : ''}{formattedDate}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <p className="font-heading text-2xl font-bold tabular-nums sm:text-3xl">{formattedTime}</p>
            <p className={cn('inline-flex items-center justify-end gap-1.5 text-xs font-medium', isLight ? 'text-muted-foreground' : 'text-navy-muted')}>
              <Radio className={cn('size-3.5', streamState === 'live' ? (isLight ? 'text-primary' : 'text-[#7fd1ca]') : 'text-waiting')} aria-hidden />
              {streamState === 'live' ? 'Live' : streamState === 'reconnecting' ? 'Reconnecting' : 'Auto-refresh'}
            </p>
          </div>
          {audioAllowed && (
            <Button
              variant={isLight ? 'outline' : 'secondary'}
              size="icon"
              aria-label={audioUnlocked ? 'Mute token announcements' : 'Enable token announcements'}
              onClick={() => setAudioUnlocked((v) => !v)}
            >
              {audioUnlocked ? <Volume2 className="size-5" aria-hidden /> : <VolumeX className="size-5" aria-hidden />}
            </Button>
          )}
          <Button
            variant={isLight ? 'outline' : 'secondary'}
            size="icon"
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 className="size-5" aria-hidden /> : <Maximize2 className="size-5" aria-hidden />}
          </Button>
        </div>
      </header>

      {query.isPending ? (
        <div className="grid flex-1 gap-6 p-6 lg:grid-cols-[1.25fr_1fr] lg:p-10" role="status" aria-label="Loading queue display">
          <Skeleton className="h-96 rounded-3xl opacity-30" />
          <Skeleton className="h-96 rounded-3xl opacity-30" />
        </div>
      ) : query.isError || !query.data ? (
        <div className="grid flex-1 place-content-center p-10 text-center" role="alert">
          <WifiOff className="mx-auto mb-3 size-12 opacity-60" aria-hidden />
          <h2 className="font-heading text-2xl font-bold">Display link is invalid or revoked</h2>
          <p className="mt-2 text-sm opacity-75">Ask your clinic administrator to generate a new TV display link in Queue Settings.</p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-6 p-6 lg:p-10">
          <div className="grid flex-1 gap-6 lg:grid-cols-[1.25fr_1fr]">
            {/* Now Serving Spotlight */}
            <section
              aria-label="Now serving"
              className={cn(
                'flex flex-col justify-center rounded-3xl border p-8 text-center lg:p-12',
                isLight ? 'border-primary/20 bg-card shadow-[var(--shadow-float)]' : 'clinical-grid border-white/15 bg-navy-surface',
              )}
            >
              <p className={cn('text-lg font-semibold tracking-widest uppercase', isLight ? 'text-primary' : 'text-[#7fd1ca]')}>
                Now Serving
              </p>
              <AnimatePresence mode="wait">
                {featured?.current ? (
                  <m.div
                    key={`${featured.current.tokenCode}:${featured.current.recallCount}`}
                    initial={{ scale: 0.92, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.96, opacity: 0 }}
                    transition={TIMING.spring}
                    className="mt-4"
                  >
                    <p
                      className={cn(
                        'font-heading text-7xl leading-none font-extrabold tracking-tight tabular-nums sm:text-8xl xl:text-[8.5rem]',
                        isLight ? 'text-navy' : 'text-white',
                      )}
                    >
                      {featured.current.tokenCode}
                    </p>
                    {featured.consultationRoom && (
                      <p
                        className={cn(
                          'mt-6 inline-flex items-center gap-2 rounded-2xl px-6 py-3 text-2xl font-bold sm:text-3xl',
                          isLight ? 'bg-ok text-ok-foreground' : 'bg-[#7fd1ca]/20 text-[#b9e8e3]',
                        )}
                      >
                        <DoorOpen className="size-7" aria-hidden />
                        {featured.consultationRoom}
                      </p>
                    )}
                    <p className={cn('mt-5 text-2xl font-semibold sm:text-3xl', isLight ? 'text-foreground' : 'text-white/90')}>
                      {featured.doctorName}
                    </p>
                    {featured.current.recallCount > 0 && (
                      <p className="mt-3 inline-flex rounded-full bg-waiting px-4 py-1 text-sm font-bold text-highlight-foreground uppercase">
                        Recall #{featured.current.recallCount}
                      </p>
                    )}
                  </m.div>
                ) : (
                  <m.p
                    key="idle"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className={cn('mt-8 text-3xl font-semibold opacity-70')}
                  >
                    Waiting for next call
                  </m.p>
                )}
              </AnimatePresence>
            </section>

            {/* Doctor Boards & Upcoming Tokens */}
            <section aria-label="Doctor queues" className="grid content-start gap-4">
              {query.data.boards.length === 0 ? (
                <div className={cn('rounded-2xl border p-8 text-center', isLight ? 'border-border bg-card' : 'border-white/12 bg-white/5')}>
                  <p className="text-lg font-medium opacity-75">No active tokens right now</p>
                </div>
              ) : (
                query.data.boards.map((board) => (
                  <div
                    key={board.key}
                    className={cn(
                      'rounded-2xl border p-5',
                      isLight ? 'border-border bg-card shadow-[var(--shadow-card)]' : 'border-white/12 bg-navy-surface/90',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="truncate font-heading text-xl font-bold">{board.doctorName}</h2>
                        <p className={cn('text-sm', isLight ? 'text-muted-foreground' : 'text-navy-muted')}>
                          {board.branchName}{board.consultationRoom ? ` · ${board.consultationRoom}` : ''}
                        </p>
                      </div>
                      <span
                        className={cn(
                          'rounded-full px-3 py-1 text-xs font-bold uppercase',
                          board.sessionStatus === 'OPEN'
                            ? (isLight ? 'bg-ok text-ok-foreground' : 'bg-[#7fd1ca]/20 text-[#b9e8e3]')
                            : 'bg-pending text-pending-foreground',
                        )}
                      >
                        {board.sessionStatus}
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className={cn('text-xs uppercase tracking-wider', isLight ? 'text-muted-foreground' : 'text-navy-muted')}>Serving</p>
                        <p className={cn('font-heading text-3xl font-extrabold tabular-nums', isLight ? 'text-primary' : 'text-[#7fd1ca]')}>
                          {board.current?.tokenCode ?? '—'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={cn('text-xs uppercase tracking-wider', isLight ? 'text-muted-foreground' : 'text-navy-muted')}>
                          Next ({board.waitingCount} waiting)
                        </p>
                        <div className="mt-1 flex flex-wrap justify-end gap-2">
                          {board.upcoming.length === 0 ? (
                            <span className="text-sm opacity-60">None</span>
                          ) : (
                            board.upcoming.map((u) => (
                              <span
                                key={u.tokenCode}
                                className={cn(
                                  'rounded-lg px-3 py-1 font-heading text-lg font-bold tabular-nums',
                                  u.priority === 'EMERGENCY'
                                    ? 'bg-destructive text-white'
                                    : u.priority === 'PRIORITY'
                                      ? 'bg-waiting text-highlight-foreground'
                                      : (isLight ? 'bg-secondary text-secondary-foreground' : 'bg-white/12 text-white'),
                                )}
                              >
                                {u.tokenCode}
                              </span>
                            ))
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </section>
          </div>

          {query.data.announcementText && (
            <footer
              className={cn(
                'rounded-2xl border px-6 py-3.5 text-center text-base font-medium',
                isLight ? 'border-border bg-card text-foreground' : 'border-white/12 bg-white/8 text-white',
              )}
            >
              {query.data.announcementText}
            </footer>
          )}
        </div>
      )}
    </main>
  )
}
