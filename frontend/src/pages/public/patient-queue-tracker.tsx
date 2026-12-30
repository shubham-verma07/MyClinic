import { useQuery } from '@tanstack/react-query'
import { Clock, DoorOpen, Languages, RefreshCw, Radio, Stethoscope, Users, WifiOff } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { useCallback, useState } from 'react'
import { useParams } from 'react-router'
import { Mark } from '@/components/logo'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { pageTitle } from '@/lib/brand'
import { formatClock } from '@/lib/format'
import { formatMinutes, useQueueStream, type PublicTrackingResponse, type QueueStatus } from '@/lib/queue'
import { TIMING } from '@/lib/motion'
import { cn } from '@/lib/utils'

const COPY = {
  en: {
    heading: 'Mera Number',
    subtitle: 'Live Queue Status',
    yourToken: 'Your Token',
    nowServing: 'Now Serving',
    ahead: 'Patients Ahead',
    estWait: 'Estimated Wait',
    estNote: 'Estimate only — actual consultation time may vary.',
    breakNote: 'Includes a scheduled doctor break.',
    outsideNote: 'May fall outside scheduled shift hours.',
    pausedBanner: 'Queue is temporarily paused by reception.',
    closedBanner: 'This queue session is closed for the day.',
    lastUpdated: 'Last updated',
    live: 'Live',
    polling: 'Auto-refreshing',
    reconnecting: 'Reconnecting…',
    refresh: 'Refresh',
    room: 'Room',
    notFound: 'This tracking link is invalid or expired.',
    notFoundSub: 'Please ask the reception desk for a fresh queue tracking link.',
    disabled: 'Public queue tracking is currently turned off by this clinic.',
    recalledBadge: 'Called again — please proceed to the room',
    status: {
      SCHEDULED: 'Scheduled',
      CHECKED_IN: 'Checked in — waiting',
      WAITING: 'Waiting in queue',
      CALLED: 'Your turn! Please proceed',
      IN_CONSULTATION: 'Consultation in progress',
      COMPLETED: 'Consultation completed',
      SKIPPED: 'Skipped — please check with reception',
      CANCELLED: 'Token cancelled',
      NO_SHOW: 'Marked as no-show',
    } satisfies Record<QueueStatus, string>,
  },
  hi: {
    heading: 'मेरा नंबर',
    subtitle: 'लाइव कतार स्थिति',
    yourToken: 'आपका टोकन',
    nowServing: 'अभी चल रहा है',
    ahead: 'आपसे पहले मरीज',
    estWait: 'अनुमानित प्रतीक्षा समय',
    estNote: 'यह केवल अनुमान है — वास्तविक समय बदल सकता है।',
    breakNote: 'इसमें डॉक्टर का निर्धारित ब्रेक शामिल है।',
    outsideNote: 'यह निर्धारित शिफ्ट समय से आगे जा सकता है।',
    pausedBanner: 'रिसेप्शन द्वारा कतार अस्थायी रूप से रोकी गई है।',
    closedBanner: 'आज के लिए यह कतार बंद हो गई है।',
    lastUpdated: 'अंतिम अपडेट',
    live: 'लाइव',
    polling: 'स्वतः अपडेट',
    reconnecting: 'दोबारा जुड़ रहे हैं…',
    refresh: 'रिफ्रेश',
    room: 'कक्ष',
    notFound: 'यह ट्रैकिंग लिंक अमान्य या समाप्त हो गया है।',
    notFoundSub: 'कृपया नए लिंक के लिए रिसेप्शन से संपर्क करें।',
    disabled: 'इस क्लिनिक द्वारा पब्लिक क्यू ट्रैकिंग अभी बंद है।',
    recalledBadge: 'दोबारा बुलाया गया है — कृपया कक्ष में जाएं',
    status: {
      SCHEDULED: 'निर्धारित',
      CHECKED_IN: 'चेक-इन पूरा — प्रतीक्षा में',
      WAITING: 'कतार में प्रतीक्षा',
      CALLED: 'आपकी बारी है! कृपया अंदर जाएं',
      IN_CONSULTATION: 'परामर्श चल रहा है',
      COMPLETED: 'परामर्श पूरा हुआ',
      SKIPPED: 'स्किप किया गया — रिसेप्शन से मिलें',
      CANCELLED: 'टोकन रद्द किया गया',
      NO_SHOW: 'अनुपस्थित चिह्नित',
    } satisfies Record<QueueStatus, string>,
  },
} as const

function statusTone(status: QueueStatus): string {
  if (status === 'CALLED' || status === 'IN_CONSULTATION') return 'bg-ok text-ok-foreground border-primary/25'
  if (status === 'NO_SHOW') return 'bg-alert text-alert-foreground border-destructive/25'
  if (status === 'SKIPPED' || status === 'WAITING' || status === 'CHECKED_IN') return 'bg-pending text-pending-foreground border-waiting/25'
  return 'bg-muted text-muted-foreground border-border'
}

export function PatientQueueTrackerPage() {
  const { token = '' } = useParams()
  const [lang, setLang] = useState<'en' | 'hi'>('en')
  const t = COPY[lang]

  const query = useQuery({
    queryKey: ['public-queue-track', token],
    enabled: token.length >= 16,
    refetchInterval: 5_000,
    retry: 1,
    queryFn: () => api<PublicTrackingResponse>(`/public/queue/track/${encodeURIComponent(token)}`),
  })

  const onStreamEvent = useCallback(() => {
    void query.refetch()
  }, [query])

  const streamState = useQueueStream(
    token.length >= 16 ? `/api/v1/public/queue/track/${encodeURIComponent(token)}/stream` : null,
    onStreamEvent,
  )

  return (
    <main className="min-h-svh bg-background text-foreground">
      <title>{pageTitle(t.heading)}</title>
      <div className="mx-auto flex min-h-svh max-w-md flex-col px-4 py-5 sm:py-8">
        <header className="mb-5 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Mark />
            <div className="min-w-0">
              <p className="font-heading text-base leading-tight font-bold text-foreground">{t.heading}</p>
              <p className="text-xs text-muted-foreground">{t.subtitle}</p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setLang((prev) => (prev === 'en' ? 'hi' : 'en'))}
            aria-label="Toggle language"
          >
            <Languages className="size-3.5" aria-hidden />
            {lang === 'en' ? 'हिंदी' : 'English'}
          </Button>
        </header>

        {query.isPending ? (
          <div className="grid gap-4" role="status" aria-label="Loading queue status">
            <Skeleton className="h-52 rounded-2xl" />
            <div className="grid grid-cols-2 gap-3">
              <Skeleton className="h-24 rounded-xl" />
              <Skeleton className="h-24 rounded-xl" />
            </div>
            <Skeleton className="h-28 rounded-xl" />
          </div>
        ) : query.isError || !query.data ? (
          <div className="my-auto rounded-2xl border border-border bg-card p-6 text-center shadow-[var(--shadow-card)]" role="alert">
            <span className="mx-auto mb-3 grid size-12 place-content-center rounded-xl bg-alert text-alert-foreground">
              <WifiOff className="size-5" aria-hidden />
            </span>
            <h1 className="font-heading text-lg font-bold">
              {(query.error as Error & { status?: number })?.status === 403 ? t.disabled : t.notFound}
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{t.notFoundSub}</p>
          </div>
        ) : (
          <div className="flex flex-1 flex-col gap-4">
            <div className="overflow-hidden rounded-2xl border border-navy/15 bg-navy text-navy-foreground shadow-[var(--shadow-card)]">
              <div className="clinical-grid px-5 pt-5 pb-6 text-center">
                <p className="text-xs font-medium tracking-wide text-navy-muted uppercase">{query.data.clinicName} · {query.data.branchName}</p>
                <p className="mt-4 text-xs font-semibold tracking-wider text-[#b9e8e3] uppercase">{t.yourToken}</p>
                <AnimatePresence mode="wait">
                  <m.p
                    key={query.data.tokenCode}
                    initial={{ scale: 0.94, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={TIMING.spring}
                    className="mt-1 font-heading text-5xl font-extrabold tracking-tight text-white tabular-nums sm:text-6xl"
                  >
                    {query.data.tokenCode}
                  </m.p>
                </AnimatePresence>
                <m.div
                  key={query.data.status}
                  initial={{ y: 4, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  transition={TIMING.ui}
                  className={cn(
                    'mt-4 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold',
                    statusTone(query.data.status),
                  )}
                  role="status"
                  aria-live="polite"
                >
                  {t.status[query.data.status]}
                </m.div>
                {query.data.status === 'CALLED' && query.data.recallCount > 0 && (
                  <p className="mt-2.5 text-xs font-semibold text-[#fde68a]">{t.recalledBadge}</p>
                )}
              </div>
              <div className="grid grid-cols-2 divide-x divide-border border-t border-border bg-card text-card-foreground">
                <div className="px-4 py-4 text-center">
                  <p className="text-xs font-medium text-muted-foreground">{t.nowServing}</p>
                  <p className="mt-1 font-heading text-2xl font-bold text-primary tabular-nums">
                    {query.data.currentServingToken ?? '—'}
                  </p>
                </div>
                <div className="px-4 py-4 text-center">
                  <p className="flex items-center justify-center gap-1 text-xs font-medium text-muted-foreground">
                    <Users className="size-3.5" aria-hidden />
                    {t.ahead}
                  </p>
                  <m.p
                    key={query.data.patientsAhead}
                    initial={{ scale: 0.9, opacity: 0.5 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={TIMING.spring}
                    className="mt-1 font-heading text-2xl font-bold text-foreground tabular-nums"
                  >
                    {query.data.patientsAhead}
                  </m.p>
                </div>
              </div>
            </div>

            {query.data.sessionStatus === 'PAUSED' && (
              <div className="rounded-xl border border-waiting/35 bg-pending px-4 py-3 text-sm font-medium text-pending-foreground" role="status">
                {t.pausedBanner}
              </div>
            )}
            {query.data.sessionStatus === 'CLOSED' && (
              <div className="rounded-xl border border-border bg-muted px-4 py-3 text-sm font-medium text-muted-foreground" role="status">
                {t.closedBanner}
              </div>
            )}

            {query.data.estimatedWait && (
              <div className="rounded-xl border border-border bg-card p-4 shadow-[var(--shadow-card)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
                    <Clock className="size-4 text-primary" aria-hidden />
                    {t.estWait}
                  </span>
                  <span className="rounded-full bg-ok px-2 py-0.5 text-[11px] font-semibold text-ok-foreground">
                    {lang === 'en' ? 'Estimate' : 'अनुमान'}
                  </span>
                </div>
                <p className="mt-2 font-heading text-3xl font-bold text-foreground tabular-nums">
                  {query.data.estimatedWait.estimatedWaitMinutes === 0
                    ? (lang === 'en' ? 'Next up' : 'आपका नंबर अगला')
                    : `${formatMinutes(query.data.estimatedWait.estimateRange[0])} – ${formatMinutes(query.data.estimatedWait.estimateRange[1])}`}
                </p>
                <p className="mt-1.5 text-xs text-muted-foreground">{t.estNote}</p>
                {query.data.estimatedWait.includesBreak && (
                  <p className="mt-1 text-xs font-medium text-pending-foreground">{t.breakNote}</p>
                )}
                {query.data.estimatedWait.outsideHours && (
                  <p className="mt-1 text-xs font-medium text-pending-foreground">{t.outsideNote}</p>
                )}
              </div>
            )}

            <div className="rounded-xl border border-border bg-card p-4 shadow-[var(--shadow-card)]">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-content-center rounded-xl bg-ok/75 text-primary">
                  <Stethoscope className="size-5" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="font-heading text-base font-bold text-foreground">{query.data.doctorName}</p>
                  {query.data.doctorSpecialization && (
                    <p className="text-xs text-muted-foreground">{query.data.doctorSpecialization}</p>
                  )}
                  {query.data.consultationRoom && (
                    <p className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs font-semibold text-secondary-foreground">
                      <DoorOpen className="size-3.5" aria-hidden />
                      {lang === 'en' && /^(room|chamber)\b/i.test(query.data.consultationRoom)
                        ? query.data.consultationRoom
                        : `${t.room}: ${query.data.consultationRoom}`}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Radio
                  className={cn(
                    'size-3.5',
                    streamState === 'live' ? 'text-primary' : 'text-waiting',
                  )}
                  aria-hidden
                />
                {streamState === 'live' ? t.live : streamState === 'reconnecting' ? t.reconnecting : t.polling}
                <span>·</span>
                <span className="tabular-nums">{t.lastUpdated} {formatClock(query.data.lastUpdatedAt, query.data.timezone)}</span>
              </span>
              <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
                <RefreshCw className="size-3.5" aria-hidden />
                {t.refresh}
              </Button>
            </footer>
          </div>
        )}
      </div>
    </main>
  )
}
