import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft, ArrowLeftRight, CalendarCheck2, Check, ChevronRight, ChevronsUpDown, Lock, LogOut, Menu, Moon,
  PanelLeftClose, PanelLeftOpen, ShieldCheck, Sun, UserRound,
} from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import * as m from 'motion/react-m'
import { Component, Suspense, useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useParams } from 'react-router'
import { toast } from 'sonner'
import { CommandMenu } from '@/components/command-menu'
import {
  AnalyticsIcon, AppointmentsIcon, ApprovalsIcon, BellIcon, BranchIcon, CalendarIcon, ClinicIcon, DoctorIcon, HistoryIcon, HolidayIcon, HomeIcon, InboxIcon, LeaveIcon, PatientIcon, ScheduleIcon, SettingsIcon, StaffIcon, type IconType,
} from '@/components/icons'
import { Mark, Wordmark } from '@/components/logo'
import { Avatar } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePendingApprovalsCount } from '@/lib/appointments'
import { api } from '@/lib/api'
import { BRAND, pageTitle } from '@/lib/brand'
import { useClinicNotices, usePlatformNotices, type Notices } from '@/lib/dashboard'
import { arrive, TIMING } from '@/lib/motion'
import { signOut, useSession, useSessionQuery } from '@/lib/session'
import { stored } from '@/lib/storage'
import { useTheme } from '@/lib/theme'
import type { Permission, Role } from '@/lib/types'
import { cn } from '@/lib/utils'

export function RequireSession() {
  const query = useSessionQuery()
  const location = useLocation()
  if (query.data) return <Outlet />
  if (query.data === null) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (query.isError) {
    return (
      <main className="grid min-h-svh place-content-center justify-items-center gap-4 bg-background p-6 text-center" role="alert">
        <p className="text-sm text-foreground">{query.error.message}</p>
        <Button onClick={() => query.refetch()}>Try again</Button>
      </main>
    )
  }
  return <div className="grid min-h-svh place-content-center bg-background text-sm text-muted-foreground" role="status">Loading…</div>
}

interface NavItem {
  to: string
  label: string
  icon: IconType
  end?: boolean
  group?: string
  block?: boolean
  badge?: number
}

const ring = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

function Nav({ items, narrow, onNavigate }: { items: NavItem[]; narrow?: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="grid gap-0.5">
      {items.map(({ to, label, icon: Icon, end, block, group, badge }, idx) => {
        const count = badge && badge > 0 ? badge : 0
        const showGroup = Boolean(group && !narrow && (idx === 0 || items[idx - 1]?.group !== group))
        const link = (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) => cn(
              ring,
              'relative flex h-9.5 items-center gap-2.5 rounded-lg px-2.5 text-[0.875rem] transition-colors max-lg:h-11',
              block && !showGroup && 'mt-4',
              isActive ? 'font-semibold text-primary' : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground',
            )}
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <m.span
                    layoutId={onNavigate ? 'nav-drawer' : 'nav'}
                    className="absolute inset-0 rounded-lg border border-primary/15 bg-ok/85"
                    transition={TIMING.ui}
                  />
                )}
                {isActive && !narrow && (
                  <span aria-hidden className="relative h-4 w-0.5 shrink-0 rounded-full bg-primary" />
                )}
                <Icon className={cn('relative size-[1.125rem] shrink-0', !isActive && 'opacity-85')} />
                <span className={cn('relative truncate', narrow && 'sr-only')}>{label}</span>
                {count > 0 && !narrow && (
                  <span
                    aria-label={`${count} pending`}
                    className="relative ml-auto grid h-5 min-w-5 place-content-center rounded-full bg-pending px-1.5 text-[11px] leading-none font-bold text-pending-foreground tabular-nums"
                  >
                    {count > 99 ? '99+' : count}
                  </span>
                )}
                {count > 0 && narrow && (
                  <>
                    <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-highlight" />
                    <span className="sr-only"> ({count} pending)</span>
                  </>
                )}
              </>
            )}
          </NavLink>
        )
        return (
          <div key={to} className="grid gap-0.5">
            {showGroup && (
              <span className={cn('px-2.5 pb-1 text-[11px] font-semibold text-muted-foreground', idx > 0 && 'mt-4')}>
                {group}
              </span>
            )}
            {narrow ? (
              <Tooltip>
                <TooltipTrigger asChild><div>{link}</div></TooltipTrigger>
                <TooltipContent side="right">{count > 0 ? `${label} (${count})` : label}</TooltipContent>
              </Tooltip>
            ) : link}
          </div>
        )
      })}
    </nav>
  )
}

function Shell({ place, nav, bell, children }: { place: string; nav: NavItem[]; bell?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [narrow, setNarrow] = useState(() => stored.get('sidebar') === 'narrow')
  const { pathname } = useLocation()
  const { dark, toggleTheme } = useTheme()
  const toggle = () => { stored.set('sidebar', narrow ? 'wide' : 'narrow'); setNarrow(!narrow) }
  const Fold = narrow ? PanelLeftOpen : PanelLeftClose

  return (
    <div className="min-h-svh bg-background lg:grid lg:grid-cols-[auto_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-card focus:p-3 focus:shadow-lg"
      >
        Skip to content
      </a>
      <aside
        className={cn(
          'sticky top-0 hidden h-svh flex-col overflow-x-hidden overflow-y-auto border-r border-border bg-card transition-[width] duration-250 ease-out lg:flex',
          narrow ? 'w-(--sidebar-narrow) px-2 py-3' : 'w-(--sidebar) px-3 py-3',
        )}
      >
        <div className={cn('mb-5 flex h-10 shrink-0 items-center', narrow ? 'justify-center' : 'px-1.5')}>
          <Link to="/" className={cn(ring, 'rounded-lg')}>
            {narrow ? <><Mark /><span className="sr-only">{BRAND.name}</span></> : <Wordmark />}
          </Link>
        </div>
        <div className="flex-1">
          <Nav items={nav} narrow={narrow} />
        </div>
        <div className="mt-4 border-t border-border pt-3">
          <Button
            variant="ghost"
            className={cn(
              'h-9.5 w-full gap-2.5 px-2.5 text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground',
              narrow ? 'justify-center' : 'justify-start',
            )}
            aria-expanded={!narrow}
            onClick={toggle}
          >
            <Fold className="size-4.5 shrink-0" />
            <span className={cn('text-xs font-medium', narrow && 'sr-only')}>
              {narrow ? 'Widen menu' : 'Narrow menu'}
            </span>
          </Button>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-(--topbar) items-center gap-1.5 border-b border-border bg-card/95 px-2 backdrop-blur-sm sm:gap-2 sm:px-4 lg:px-7">
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="size-11 lg:hidden" aria-label="Open menu">
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[17.5rem] gap-5 overflow-y-auto bg-card p-3 pt-4 text-sm">
              <SheetTitle className="flex h-10 items-center px-1.5"><Wordmark /></SheetTitle>
              <SheetDescription className="sr-only">Pages of this app</SheetDescription>
              <Nav items={nav} onNavigate={() => setOpen(false)} />
            </SheetContent>
          </Sheet>
          <PlaceSwitcher place={place} />
          <Breadcrumbs nav={nav} />
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            <CommandMenu pages={nav} />
            {bell}
            <Button
              variant="ghost"
              size="icon"
              className="max-sm:hidden"
              aria-label={dark ? 'Light theme' : 'Dark theme'}
              onClick={toggleTheme}
            >
              {dark ? <Sun className="size-4.5" /> : <Moon className="size-4.5" />}
            </Button>
            <ProfileMenu />
          </div>
        </header>

        <main id="content" tabIndex={-1} className="mx-auto max-w-page px-gutter pt-6 pb-20 outline-none lg:pt-8">
          <PageBoundary key={pathname}>
            <Suspense fallback={<PageSkeleton />}>
              <AnimatePresence mode="wait" initial={false}>
                <m.div key={pathname} {...arrive}>{children}</m.div>
              </AnimatePresence>
            </Suspense>
          </PageBoundary>
        </main>
      </div>
    </div>
  )
}

/** Sub-routes matched for breadcrumb display */
const DETAILS: [RegExp, string][] = [
  [/\/appointments\/[^/]+$/, 'Appointment details'],
  [/\/doctors\/[^/]+\/hours$/, 'Working hours'],
  [/\/doctors\/[^/]+$/, 'Doctor profile'],
  [/\/patients\/[^/]+$/, 'Patient 360'],
  [/\/clinics\/[^/]+$/, 'Clinic details'],
  [/\/settings\/billing$/, 'Plan & usage'],
  [/\/settings\/queue$/, 'Queue settings'],
  [/\/queue\/summary$/, 'Aaj Ka Hisaab'],
  [/\/settings\/calendar$/, 'Calendar integration'],
  [/\/settings\/notifications$/, 'Notifications & automation'],
  [/\/settings\/privacy$/, 'Privacy & data'],
  [/\/integrations\/google-calendar$/, 'Google Calendar'],
  [/\/integrations\/whatsapp$/, 'WhatsApp'],
  [/\/notifications$/, 'Notifications'],
  [/\/settings\/[^/]+$|\/profile$/, 'Clinic profile'],
]

function Breadcrumbs({ nav }: { nav: NavItem[] }) {
  const { pathname } = useLocation()
  const at = pathname.endsWith('/profile') ? pathname.replace('/profile', '/settings') : pathname
  const parent = nav.findLast((n) => at === n.to || (!n.end && at.startsWith(`${n.to}/`)))
  if (!parent) return null
  const detail = pathname === parent.to ? undefined : DETAILS.find(([path]) => path.test(pathname))?.[1]
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 max-md:hidden">
      <ol className="flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground [&_svg]:size-3.5">
        <li className="flex items-center gap-1.5">
          <ChevronRight aria-hidden className="text-muted-foreground/60" />
          {detail ? (
            <Link to={parent.to} className={cn(ring, 'rounded underline-offset-4 hover:text-foreground hover:underline')}>
              {parent.label}
            </Link>
          ) : (
            <span aria-current="page" className="font-medium text-foreground">{parent.label}</span>
          )}
        </li>
        {detail && (
          <li className="flex min-w-0 items-center gap-1.5">
            <ChevronRight aria-hidden className="text-muted-foreground/60" />
            <span aria-current="page" className="truncate font-medium text-foreground">{detail}</span>
          </li>
        )}
      </ol>
    </nav>
  )
}

const PlatformBell = () => <Bell notices={usePlatformNotices()} moreTo="/platform/clinics" moreLabel="See all clinics" inboxTo="/platform/notifications" />
const ClinicBell = ({ clinicId }: { clinicId: string }) => <Bell notices={useClinicNotices()} moreTo={`/c/${clinicId}/leave`} moreLabel="See all requests" inboxTo={`/c/${clinicId}/notifications`} clinicId={clinicId} />

function Bell({ notices: { items, total, more, isPending, error, refetch }, moreTo, moreLabel, inboxTo, clinicId }: {
  notices: Notices; moreTo: string; moreLabel: string; inboxTo: string; clinicId?: string
}) {
  const [open, setOpen] = useState(false)
  const unread = useQuery({
    queryKey: clinicId ? ['clinic', clinicId, 'notifications', 'unread'] : ['platform', 'notifications', 'unread'],
    queryFn: () => api<{ count: number }>('/notifications/unread-count', clinicId ? { clinicId } : undefined),
    refetchInterval: 60_000,
    retry: false,
  })
  const unreadCount = unread.data?.count ?? 0
  const badgeTotal = total + unreadCount
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative max-md:size-11">
          <BellIcon className="size-5" />
          <span className="sr-only">Notifications{badgeTotal > 0 && `, ${badgeTotal} waiting`}</span>
          {badgeTotal > 0 && (
            <m.span
              key={badgeTotal}
              initial={{ scale: 0.7, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={TIMING.spring}
              aria-hidden
              className="absolute top-1 right-1 grid h-4.5 min-w-4.5 place-content-center rounded-full bg-highlight px-1 text-[10px] leading-none font-bold text-highlight-foreground tabular-nums"
            >
              {badgeTotal > 9 ? '99+' : badgeTotal}
            </m.span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Notifications" className="w-88 max-w-[calc(100vw-1.5rem)] gap-0 border-border p-0 text-sm shadow-[var(--shadow-float)]">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="font-heading text-sm font-bold text-foreground">Waiting for you</h2>
          {unreadCount > 0 && (
            <span className="rounded-full bg-ok px-2 py-0.5 text-[11px] font-semibold text-ok-foreground tabular-nums">
              {unreadCount} unread
            </span>
          )}
        </div>
        {error ? (
          <div role="alert" className="grid justify-items-start gap-2 p-4">
            <p className="text-sm text-destructive">{error.message}</p>
            <Button variant="outline" size="sm" onClick={refetch}>Try again</Button>
          </div>
        ) : isPending ? (
          <p role="status" className="p-4 text-muted-foreground">Loading…</p>
        ) : items.length === 0 ? (
          <p className="p-5 text-center text-muted-foreground">Nothing is waiting for you.</p>
        ) : (
          <ul className="max-h-80 divide-y divide-border overflow-y-auto">
            {items.map((n) => (
              <li key={n.id}>
                <Link
                  to={n.to}
                  onClick={() => setOpen(false)}
                  className="block px-4 py-3 transition-colors outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  <span className="block font-medium text-foreground break-words">{n.title}</span>
                  {n.text && <span className="mt-0.5 block text-xs text-muted-foreground">{n.text}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-4 py-2.5 text-xs">
          <Link to={inboxTo} onClick={() => setOpen(false)} className="font-semibold text-primary underline-offset-4 hover:underline">
            Open notification center
          </Link>
          {(total > items.length || more) && (
            <Link to={moreTo} onClick={() => setOpen(false)} className="font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              {moreLabel}
            </Link>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const PageSkeleton = () => (
  <div className="grid gap-6" role="status" aria-label="Loading">
    <Skeleton className="h-9 w-56 rounded-lg" />
    <Skeleton className="h-44 rounded-2xl" />
    <Skeleton className="h-72 rounded-xl" />
  </div>
)

function PlaceSwitcher({ place }: { place: string }) {
  const { user, clinics } = useSession()
  const name = <span className="truncate font-heading text-sm font-bold text-foreground sm:text-[0.9375rem]">{place}</span>
  if (clinics.length + (user.isSuperAdmin ? 1 : 0) < 2) {
    return <div className="flex min-w-0 items-center px-2">{name}</div>
  }
  const item = (to: string, label: string) => (
    <DropdownMenuItem key={to} asChild>
      <Link to={to}>
        <span className="min-w-0 flex-1 break-words">{label}</span>
        {label === place && <><Check className="text-primary" /><span className="sr-only">(open now)</span></>}
      </Link>
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="h-10 min-w-0 shrink gap-1.5 rounded-lg px-2.5">
          {name}
          <span className="sr-only">, switch clinic</span>
          <ChevronsUpDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-60">
        {user.isSuperAdmin && item('/platform', PLATFORM)}
        {clinics.map((c) => item(`/c/${c.id}`, c.name))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ProfileMenu() {
  const { user, clinics } = useSession()
  const { dark, toggleTheme } = useTheme()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-10 rounded-full">
          <span className="sr-only">{user.fullName}</span>
          <Avatar name={user.fullName} size="md" tone="navy" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-60">
        <DropdownMenuLabel className="font-normal">
          <span className="block font-heading text-sm font-bold text-foreground">{user.fullName}</span>
          <span className="block text-xs break-all text-muted-foreground">{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {clinics.length + (user.isSuperAdmin ? 1 : 0) > 1 && (
          <DropdownMenuItem asChild>
            <Link to="/clinics"><ArrowLeftRight />Switch clinic</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link to="/account"><UserRound />My account</Link>
        </DropdownMenuItem>
        <DropdownMenuItem className="sm:hidden" onSelect={toggleTheme}>
          {dark ? <Sun /> : <Moon />}{dark ? 'Light theme' : 'Dark theme'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { signOut().catch((e: Error) => toast.error(e.message)) }}>
          <LogOut />Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const PLATFORM = BRAND.admin

export function PlatformShell() {
  const { user, mfa } = useSession()
  if (!user.isSuperAdmin) return <Navigate to="/" replace />
  if (mfa.setupRequired) return <Navigate to="/account" replace />
  return (
    <Shell place={PLATFORM} bell={<PlatformBell />} nav={[
      { to: '/platform', label: 'Home', icon: HomeIcon, end: true, group: 'Platform' },
      { to: '/platform/business', label: 'Business overview', icon: AnalyticsIcon, group: 'Platform' },
      { to: '/platform/clinics', label: 'Clinics', icon: ClinicIcon, group: 'Platform' },
      { to: '/platform/contracts', label: 'Contracts', icon: AppointmentsIcon, group: 'Business & Contracts' },
      { to: '/platform/quotations', label: 'Quotations', icon: ScheduleIcon, group: 'Business & Contracts' },
      { to: '/platform/payments', label: 'Payments', icon: ApprovalsIcon, group: 'Business & Contracts' },
      { to: '/platform/invoices', label: 'Invoices & receipts', icon: InboxIcon, group: 'Business & Contracts' },
      { to: '/platform/licenses', label: 'Licenses', icon: BranchIcon, group: 'Business & Contracts' },
      { to: '/platform/renewals', label: 'Renewals', icon: LeaveIcon, group: 'Business & Contracts' },
      { to: '/platform/reports', label: 'Revenue reports', icon: AnalyticsIcon, group: 'Business & Contracts' },
      { to: '/platform/service-pricing', label: 'Pricing & GST', icon: SettingsIcon, group: 'Business & Contracts' },
      { to: '/platform/billing', label: 'Legacy plans', icon: AppointmentsIcon, group: 'Governance' },
      { to: '/platform/contract-audit', label: 'Contract audit', icon: HistoryIcon, group: 'Governance' },
      { to: '/platform/activity', label: 'Activity history', icon: HistoryIcon, group: 'Governance' },
    ]}>
      <Outlet />
    </Shell>
  )
}

const CLINIC_NAV: (NavItem & { needs: Permission; role?: Role })[] = [
  { to: '', label: 'Today', icon: HomeIcon, end: true, group: 'Workspace', needs: 'clinic:read' },
  { to: '/calendar', label: 'Calendar', icon: CalendarIcon, group: 'Workspace', needs: 'doctor:read' },
  { to: '/appointments', label: 'Appointments', icon: AppointmentsIcon, group: 'Workspace', needs: 'appointment:read' },
  { to: '/queue', label: 'Patient queue', icon: ScheduleIcon, end: true, group: 'Workspace', needs: 'appointment:read' },
  { to: '/queue/summary', label: 'Aaj Ka Hisaab', icon: AnalyticsIcon, group: 'Workspace', needs: 'appointment:read' },
  { to: '/approvals', label: 'Approvals', icon: ApprovalsIcon, group: 'Workspace', needs: 'appointment:approve' },
  { to: '/me', label: 'My schedule', icon: ScheduleIcon, group: 'Workspace', needs: 'schedule:request', role: 'DOCTOR' },
  { to: '/patients', label: 'Patients', icon: PatientIcon, block: true, group: 'Care & People', needs: 'patient:read' },
  { to: '/waiting-list', label: 'Waiting list', icon: HistoryIcon, group: 'Care & People', needs: 'appointment:manage' },
  { to: '/substitutions', label: 'Substitutions', icon: DoctorIcon, group: 'Care & People', needs: 'appointment:manage' },
  { to: '/no-shows', label: 'No-show review', icon: ApprovalsIcon, group: 'Care & People', needs: 'appointment:manage' },
  { to: '/feedback', label: 'Feedback', icon: AnalyticsIcon, group: 'Care & People', needs: 'clinic:update' },
  { to: '/inbox', label: 'WhatsApp inbox', icon: InboxIcon, group: 'Care & People', needs: 'patient:manage' },
  { to: '/analytics', label: 'Analytics', icon: AnalyticsIcon, group: 'Care & People', needs: 'appointment:read' },
  { to: '/doctors', label: 'Doctors', icon: DoctorIcon, group: 'Care & People', needs: 'doctor:read-all' },
  { to: '/leave', label: 'Leave', icon: LeaveIcon, group: 'Care & People', needs: 'doctor:read' },
  { to: '/holidays', label: 'Holidays', icon: HolidayIcon, group: 'Care & People', needs: 'doctor:read' },
  { to: '/branches', label: 'Branches', icon: BranchIcon, block: true, group: 'Administration', needs: 'branch:read' },
  { to: '/staff', label: 'Staff', icon: StaffIcon, group: 'Administration', needs: 'staff:read' },
  { to: '/business', label: 'Business & service', icon: AppointmentsIcon, group: 'Administration', needs: 'clinic:update' },
  { to: '/activity', label: 'Activity history', icon: HistoryIcon, group: 'Administration', needs: 'audit:read' },
  { to: '/settings', label: 'Settings', icon: SettingsIcon, group: 'Administration', needs: 'clinic:read' },
]

export function ClinicShell() {
  const { clinicId } = useParams()
  const clinic = useSession().clinics.find((c) => c.id === clinicId)
  const pendingApprovals = usePendingApprovalsCount(
    clinic?.id ?? '',
    Boolean(clinic && clinic.status === 'ACTIVE' && clinic.permissions.includes('appointment:approve')),
  )
  if (!clinic) return <Navigate to="/clinics" replace />
  const nav = CLINIC_NAV
    .filter((n) => clinic.permissions.includes(n.needs) && (!n.role || clinic.roles.includes(n.role)))
    .map((n) => ({ ...n, to: `/c/${clinic.id}${n.to}`, badge: n.to === '/approvals' ? pendingApprovals : undefined }))
  return (
    <Shell key={clinic.id} place={clinic.name} nav={clinic.status === 'ACTIVE' ? nav : []} bell={clinic.status === 'ACTIVE' && <ClinicBell clinicId={clinic.id} />}>
      {clinic.status === 'ACTIVE' ? <Outlet /> : (
        <div className="grid justify-items-center gap-2 py-16 text-center">
          <span aria-hidden className="mb-2 grid size-14 place-content-center rounded-2xl bg-pending text-pending-foreground">
            <Lock className="size-6" />
          </span>
          <h1 className="font-editorial text-3xl font-medium">{clinic.name} is paused</h1>
          <p className="max-w-prose text-sm text-muted-foreground">
            Nobody can open its records until the {BRAND.admin} reactivates it. Contact support to sort this out.
          </p>
        </div>
      )}
    </Shell>
  )
}

export function RequirePermission({ permission }: { permission: Permission }) {
  const { clinicId } = useParams()
  const clinic = useSession().clinics.find((c) => c.id === clinicId)
  return clinic?.permissions.includes(permission) ? <Outlet /> : <Navigate to={`/c/${clinicId}`} replace />
}

/**
 * Signed-out authentication shell. Form sits first in DOM order for keyboard accessibility.
 * Right side uses a refined Deep Clinical Navy architectural panel instead of cartoon art.
 */
export function DoorPage({ title, plate, children }: { title: string; plate?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col-reverse justify-end bg-card lg:flex-row lg:justify-normal">
      <title>{pageTitle(title)}</title>
      <main className="flex flex-1 flex-col justify-center bg-card px-5 py-8 sm:px-10 lg:min-w-[29rem]">
        <m.div {...arrive} className="mx-auto grid w-full max-w-sm gap-6 max-lg:mb-auto">
          <div className="flex items-center justify-between gap-3">
            {plate ? (
              <div className="flex min-w-0 items-center gap-2.5">
                <Mark />
                <span className="min-w-0 font-heading text-base font-bold break-words">{plate}</span>
              </div>
            ) : (
              <Link to="/" className={cn(ring, 'rounded-lg')}>
                <Wordmark />
              </Link>
            )}
            <Link
              to="/"
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft aria-hidden className="size-3.5" />
              Home
            </Link>
          </div>
          <div>
            <h1 className="font-editorial text-[2.15rem] leading-tight font-medium text-foreground">{title}</h1>
          </div>
          {children}
        </m.div>
      </main>

      <div className="clinical-grid relative flex shrink-0 flex-col justify-between overflow-hidden bg-navy px-6 py-8 text-navy-foreground sm:px-10 lg:w-[52%] lg:p-14">
        <div className="pointer-events-none absolute -right-24 -bottom-24 size-96 rounded-full bg-teal/20" aria-hidden />
        <div className="relative max-lg:hidden">
          <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/8 px-3 py-1 text-xs font-medium text-[#b9e8e3]">
            <ShieldCheck aria-hidden className="size-3.5" />
            Tenant-isolated clinic workspace
          </p>
        </div>

        <div className="relative my-auto max-w-lg py-4 lg:py-10">
          <p lang="hi-Latn" className="font-editorial text-2xl leading-snug font-medium text-balance text-white sm:text-3xl lg:text-[2.5rem]">
            {BRAND.tagline}
          </p>
          <p className="mt-3 text-sm leading-relaxed text-navy-muted max-lg:hidden sm:text-base">
            Multi-branch scheduling, zero-PII calendars, Patient 360 records, and consent-gated WhatsApp workflows—connected inside one calm interface.
          </p>

          {/* Subtle architectural schedule preview card (desktop) */}
          <div className="mt-8 hidden rounded-2xl border border-white/12 bg-navy-surface/90 p-5 shadow-[var(--shadow-float)] lg:block" aria-hidden>
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-heading font-semibold text-white">
                <CalendarCheck2 className="size-3.5 text-[#7fd1ca]" />
                Zero-PII clinic timeline · Preview
              </span>
              <span className="text-navy-muted">Demo</span>
            </div>
            <div className="grid gap-2.5">
              {[
                { name: 'Morning OPD', width: '68%', left: '6%' },
                { name: 'Afternoon Consults', width: '48%', left: '34%' },
                { name: 'Evening Follow-ups', width: '38%', left: '54%' },
              ].map((bar) => (
                <div key={bar.name} className="grid grid-cols-[7.5rem_1fr] items-center gap-3 text-xs">
                  <span className="truncate text-navy-muted">{bar.name}</span>
                  <div className="relative h-4 overflow-hidden rounded bg-white/8">
                    <span
                      style={{ left: bar.left, width: bar.width }}
                      className="absolute inset-y-0 rounded bg-[#7fd1ca]/55"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <p className="relative text-xs text-navy-muted max-lg:hidden">
          Access tokens remain in memory only. Protected by role-based clinic permissions and optional two-step verification.
        </p>
      </div>
    </div>
  )
}

export function ErrorPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-[70svh] place-content-center justify-items-center gap-2 p-6 text-center">
      <title>{pageTitle(title)}</title>
      <span aria-hidden className="mb-2 grid size-14 place-content-center rounded-2xl bg-sage text-primary">
        <ShieldCheck className="size-6.5" />
      </span>
      <h1 className="font-editorial text-3xl font-medium">{title}</h1>
      {children}
    </div>
  )
}

class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <ErrorPage title="This page did not load">
        <p className="mb-3 text-sm text-muted-foreground">Your saved data is safe. Load the page again to continue.</p>
        <Button onClick={() => location.reload()}>Load again</Button>
      </ErrorPage>
    )
  }
}
