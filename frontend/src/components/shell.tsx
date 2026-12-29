import { useQuery } from '@tanstack/react-query'
import { ArrowLeftRight, Check, ChevronRight, ChevronsUpDown, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Sun, UserRound } from 'lucide-react'
import * as m from 'motion/react-m'
import { Component, Suspense, useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useParams } from 'react-router'
import { toast } from 'sonner'
import { CommandMenu } from '@/components/command-menu'
import {
  AppointmentsIcon, ApprovalsIcon, BellIcon, BranchIcon, CalendarIcon, ClinicIcon, DoctorIcon, HistoryIcon, HolidayIcon, HomeIcon, LeaveIcon, PatientIcon, ScheduleIcon, SettingsIcon, StaffIcon, type IconType,
} from '@/components/icons'
import { Illustration } from '@/components/illustration'
import { Mark, Wordmark } from '@/components/logo'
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
import { useClinicNotices, usePlatformNotices, type Notices } from '@/lib/dashboard'
import { initials } from '@/lib/format'
import { arrive, TIMING } from '@/lib/motion'
import { signOut, useSession, useSessionQuery } from '@/lib/session'
import { stored } from '@/lib/storage'
import { BRAND, pageTitle } from '@/lib/brand'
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
      <main className="grid min-h-svh place-content-center justify-items-center gap-4 p-6 text-center" role="alert">
        <p>{query.error.message}</p>
        <Button onClick={() => query.refetch()}>Try again</Button>
      </main>
    )
  }
  return <div className="grid min-h-svh place-content-center text-muted-foreground" role="status">Loading…</div>
}

interface NavItem { to: string; label: string; icon: IconType; end?: boolean; /** Starts a new block of the menu */ block?: boolean; badge?: number }

const ring = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

function Nav({ items, narrow, onNavigate }: { items: NavItem[]; narrow?: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="grid gap-0.5">
      {items.map(({ to, label, icon: Icon, end, block, badge }) => {
        const count = badge && badge > 0 ? badge : 0
        const link = (
          <NavLink
            key={to} to={to} end={end} onClick={onNavigate}
            className={({ isActive }) => cn(
              ring, 'relative flex h-10 items-center gap-3 rounded-lg px-3 transition-colors max-lg:h-11', block && 'mt-5',
              isActive ? 'font-semibold text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {({ isActive }) => <>
              {isActive && <m.span layoutId={onNavigate ? 'nav-drawer' : 'nav'} className="absolute inset-0 rounded-lg bg-ok" transition={TIMING.ui} />}
              <Icon className="relative size-[1.375rem] shrink-0" />
              <span className={cn('relative truncate', narrow && 'sr-only')}>{label}</span>
              {count > 0 && !narrow && (
                <span aria-label={`${count} pending`} className="relative ml-auto grid h-5 min-w-5 place-content-center rounded-full bg-pending px-1.5 text-xs leading-none font-bold text-pending-foreground tabular-nums">
                  {count > 99 ? '99+' : count}
                </span>
              )}
              {count > 0 && narrow && (
                <>
                  <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full bg-highlight" />
                  <span className="sr-only"> ({count} pending)</span>
                </>
              )}
            </>}
          </NavLink>
        )
        // The div is needed: asChild would turn the link's className function into text
        return narrow ? <Tooltip key={to}><TooltipTrigger asChild><div>{link}</div></TooltipTrigger><TooltipContent side="right">{count > 0 ? `${label} (${count})` : label}</TooltipContent></Tooltip> : link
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
    <div className="min-h-svh lg:grid lg:grid-cols-[auto_minmax(0,1fr)]">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-card focus:p-3">Skip to content</a>
      <aside className={cn('sticky top-0 hidden h-svh flex-col gap-5 overflow-x-hidden overflow-y-auto border-r bg-card p-3 transition-[width] lg:flex', narrow ? 'w-(--sidebar-narrow)' : 'w-(--sidebar)')}>
        <div className="flex h-10 shrink-0 items-center px-1.5">{narrow ? <><Mark /><span className="sr-only">{BRAND.name}</span></> : <Wordmark />}</div>
        <Nav items={nav} narrow={narrow} />
        <Button variant="ghost" className={cn('mt-auto h-10 gap-3 px-3 text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground', !narrow && 'justify-start')} aria-expanded={!narrow} onClick={toggle}>
          <Fold className="size-5" /><span className={cn(narrow && 'sr-only')}>{narrow ? 'Widen menu' : 'Narrow menu'}</span>
        </Button>
      </aside>
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-(--topbar) items-center gap-1.5 border-b bg-card px-2 sm:gap-2 sm:px-3 lg:px-6">
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild><Button variant="ghost" size="icon" className="size-11 lg:hidden" aria-label="Open menu"><Menu className="size-5" /></Button></SheetTrigger>
            <SheetContent side="left" className="gap-5 overflow-y-auto p-3 pt-4 text-base">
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
            <Button variant="ghost" size="icon" className="max-sm:hidden" aria-label={dark ? 'Light theme' : 'Dark theme'} onClick={toggleTheme}>{dark ? <Sun className="size-5" /> : <Moon className="size-5" />}</Button>
            <ProfileMenu />
          </div>
        </header>
        <main id="content" tabIndex={-1} className="mx-auto max-w-page px-gutter pt-6 pb-20 outline-none lg:pt-8">
          <PageBoundary key={pathname}>
            <Suspense fallback={<PageSkeleton />}><m.div {...arrive}>{children}</m.div></Suspense>
          </PageBoundary>
        </main>
      </div>
    </div>
  )
}

/** Pages below a menu item, by the last part of their address */
const DETAILS: [RegExp, string][] = [
  [/\/appointments\/[^/]+$/, 'Appointment details'], [/\/doctors\/[^/]+\/hours$/, 'Working hours'], [/\/doctors\/[^/]+$/, 'Doctor profile'], [/\/patients\/[^/]+$/, 'Patient profile'],
  [/\/clinics\/[^/]+$/, 'Clinic details'], [/\/settings\/billing$/, 'Plan & usage'], [/\/settings\/calendar$/, 'Calendar integration'], [/\/settings\/notifications$/, 'Notifications & automation'], [/\/settings\/privacy$/, 'Privacy & data'], [/\/integrations\/google-calendar$/, 'Google Calendar'], [/\/integrations\/whatsapp$/, 'WhatsApp'], [/\/notifications$/, 'Notifications'], [/\/settings\/[^/]+$|\/profile$/, 'Clinic profile'],
]

/** Where one is below the clinic, which the switcher before it names. */
function Breadcrumbs({ nav }: { nav: NavItem[] }) {
  const { pathname } = useLocation()
  const at = pathname.endsWith('/profile') ? pathname.replace('/profile', '/settings') : pathname
  const parent = nav.findLast((n) => at === n.to || (!n.end && at.startsWith(`${n.to}/`)))
  if (!parent) return null
  const detail = pathname === parent.to ? undefined : DETAILS.find(([path]) => path.test(pathname))?.[1]
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 max-md:hidden">
      <ol className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground [&_svg]:size-4">
        <li className="flex items-center gap-1.5"><ChevronRight aria-hidden />{detail ? <Link to={parent.to} className={cn(ring, 'rounded underline-offset-4 hover:underline')}>{parent.label}</Link> : <span aria-current="page">{parent.label}</span>}</li>
        {detail && <li className="flex min-w-0 items-center gap-1.5"><ChevronRight aria-hidden /><span aria-current="page" className="truncate">{detail}</span></li>}
      </ol>
    </nav>
  )
}

const PlatformBell = () => <Bell notices={usePlatformNotices()} moreTo="/platform/clinics" moreLabel="See all clinics" inboxTo="/platform/notifications" />
const ClinicBell = ({ clinicId }: { clinicId: string }) => <Bell notices={useClinicNotices()} moreTo={`/c/${clinicId}/leave`} moreLabel="See all requests" inboxTo={`/c/${clinicId}/notifications`} clinicId={clinicId} />

/** What waits for this person plus unread persisted in-app alerts. */
function Bell({ notices: { items, total, more, isPending, error, refetch }, moreTo, moreLabel, inboxTo, clinicId }: { notices: Notices; moreTo: string; moreLabel: string; inboxTo: string; clinicId?: string }) {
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
          <BellIcon className="size-[1.375rem]" /><span className="sr-only">Notifications{badgeTotal > 0 && `, ${badgeTotal} waiting`}</span>
          {badgeTotal > 0 && <span aria-hidden className="absolute top-0.5 right-0.5 grid h-[1.125rem] min-w-[1.125rem] place-content-center rounded-full bg-highlight px-1 text-xs leading-none font-bold text-highlight-foreground">{badgeTotal > 9 ? '9+' : badgeTotal}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Notifications" className="w-88 max-w-[calc(100vw-1.5rem)] gap-0 p-0 text-base">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="font-bold">Waiting for you</h2>
          {unreadCount > 0 && <span className="text-xs font-semibold text-primary tabular-nums">{unreadCount} unread</span>}
        </div>
        {error ? <div role="alert" className="grid justify-items-start gap-2 p-4"><p>{error.message}</p><Button variant="outline" onClick={refetch}>Try again</Button></div>
          : isPending ? <p role="status" className="p-4 text-muted-foreground">Loading…</p>
            : items.length === 0 ? <p className="p-4 text-muted-foreground">Nothing is waiting for you.</p> : (
              <ul className="max-h-80 divide-y overflow-y-auto">
                {items.map((n) => (
                  <li key={n.id}><Link to={n.to} onClick={() => setOpen(false)} className="block px-4 py-3 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"><span className="block font-medium break-words">{n.title}</span>{n.text && <span className="block text-sm text-muted-foreground">{n.text}</span>}</Link></li>
                ))}
              </ul>
            )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm text-muted-foreground">
          <Link to={inboxTo} onClick={() => setOpen(false)} className="font-medium text-primary underline underline-offset-4">Open notification center</Link>
          {(total > items.length || more) && <Link to={moreTo} onClick={() => setOpen(false)} className="font-medium text-primary underline underline-offset-4">{moreLabel}</Link>}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const PageSkeleton = () => (
  <div className="grid gap-6" role="status" aria-label="Loading"><Skeleton className="h-9 w-48" /><Skeleton className="h-72 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>
)

/** The clinic one works in, and the way to the others */
function PlaceSwitcher({ place }: { place: string }) {
  const { user, clinics } = useSession()
  const name = <span className="truncate font-heading text-lg font-semibold">{place}</span>
  if (clinics.length + (user.isSuperAdmin ? 1 : 0) < 2) return <div className="flex min-w-0 px-2">{name}</div>
  const item = (to: string, label: string) => (
    <DropdownMenuItem key={to} asChild><Link to={to}><span className="min-w-0 flex-1 break-words">{label}</span>{label === place && <><Check /><span className="sr-only">(open now)</span></>}</Link></DropdownMenuItem>
  )
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" className="h-11 min-w-0 shrink px-2">{name}<span className="sr-only">, switch clinic</span><ChevronsUpDown className="text-muted-foreground" /></Button></DropdownMenuTrigger>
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
        <Button variant="ghost" size="icon" className="size-11 rounded-full">
          <span className="sr-only">{user.fullName}</span>
          <span aria-hidden className="grid size-9 place-content-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">{initials(user.fullName)}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-60">
        <DropdownMenuLabel className="font-normal"><span className="block text-base font-medium text-foreground">{user.fullName}</span><span className="break-all text-muted-foreground">{user.email}</span></DropdownMenuLabel>
        <DropdownMenuSeparator />
        {clinics.length + (user.isSuperAdmin ? 1 : 0) > 1 && <DropdownMenuItem asChild><Link to="/clinics"><ArrowLeftRight />Switch clinic</Link></DropdownMenuItem>}
        <DropdownMenuItem asChild><Link to="/account"><UserRound />My account</Link></DropdownMenuItem>
        <DropdownMenuItem className="sm:hidden" onSelect={toggleTheme}>{dark ? <Sun /> : <Moon />}{dark ? 'Light theme' : 'Dark theme'}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { signOut().catch((e: Error) => toast.error(e.message)) }}><LogOut />Sign out</DropdownMenuItem>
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
      { to: '/platform', label: 'Home', icon: HomeIcon, end: true },
      { to: '/platform/clinics', label: 'Clinics', icon: ClinicIcon },
      { to: '/platform/billing', label: 'Billing', icon: AppointmentsIcon },
      { to: '/platform/activity', label: 'Activity history', icon: HistoryIcon },
    ]}>
      <Outlet />
    </Shell>
  )
}

const CLINIC_NAV: (NavItem & { needs: Permission; role?: Role })[] = [
  { to: '', label: 'Today', icon: HomeIcon, end: true, needs: 'clinic:read' },
  { to: '/calendar', label: 'Calendar', icon: CalendarIcon, needs: 'doctor:read' },
  { to: '/appointments', label: 'Appointments', icon: AppointmentsIcon, needs: 'appointment:read' },
  { to: '/approvals', label: 'Approvals', icon: ApprovalsIcon, needs: 'appointment:approve' },
  { to: '/me', label: 'My schedule', icon: ScheduleIcon, needs: 'schedule:request', role: 'DOCTOR' },
  { to: '/patients', label: 'Patients', icon: PatientIcon, block: true, needs: 'patient:read' },
  { to: '/doctors', label: 'Doctors', icon: DoctorIcon, needs: 'doctor:read-all' },
  { to: '/leave', label: 'Leave', icon: LeaveIcon, needs: 'doctor:read' },
  { to: '/holidays', label: 'Holidays', icon: HolidayIcon, needs: 'doctor:read' },
  { to: '/branches', label: 'Branches', icon: BranchIcon, block: true, needs: 'branch:read' },
  { to: '/staff', label: 'Staff', icon: StaffIcon, needs: 'staff:read' },
  { to: '/activity', label: 'Activity history', icon: HistoryIcon, needs: 'audit:read' },
  { to: '/settings', label: 'Settings', icon: SettingsIcon, needs: 'clinic:read' },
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
    // key: switching clinics starts every page, form and filter afresh
    <Shell key={clinic.id} place={clinic.name} nav={clinic.status === 'ACTIVE' ? nav : []} bell={clinic.status === 'ACTIVE' && <ClinicBell clinicId={clinic.id} />}>
      {clinic.status === 'ACTIVE' ? <Outlet /> : (
        <div className="grid justify-items-center gap-1 py-12 text-center">
          <Illustration art="dayOff" className="mb-4 w-48" />
          <h1 className="text-2xl font-bold">{clinic.name} is paused</h1>
          <p className="max-w-prose text-muted-foreground">Nobody can open its records until the {BRAND.admin} reactivates it. Contact support to sort this out.</p>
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

/** Signed-out pages: the form, and the reception beside it or above it on small screens. The form comes first for the keyboard. */
export function DoorPage({ title, plate, children }: { title: string; plate?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col-reverse justify-end bg-card lg:flex-row lg:justify-normal">
      <title>{pageTitle(title)}</title>
      <main className="flex flex-1 flex-col justify-center px-5 py-8 sm:px-10 lg:min-w-[27rem]">
        <m.div {...arrive} className="mx-auto grid w-full max-w-sm gap-7 max-lg:mb-auto">
          {plate
            ? <div className="flex items-center gap-3"><Mark /><span className="min-w-0 font-heading text-lg font-bold break-words">{plate}</span></div>
            : <Wordmark className="h-9" />}
          <h1 className="text-3xl font-extrabold">{title}</h1>
          {children}
        </m.div>
      </main>
      <div className="flex shrink-0 items-center justify-center gap-x-6 gap-y-8 bg-scene px-5 py-4 sm:px-10 lg:w-[54%] lg:flex-col lg:p-12">
        <Illustration art="reception" className="w-36 sm:w-52 lg:w-[min(34rem,72svh)]" />
        <p lang="hi-Latn" className="max-w-[16ch] font-heading text-xl leading-snug font-bold text-balance text-ok-foreground sm:text-2xl lg:max-w-none lg:text-3xl">{BRAND.tagline}</p>
      </div>
    </div>
  )
}

/** Errors that end a page: a wrong address, or a part of the app that did not load. */
export function ErrorPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-[70svh] place-content-center justify-items-center gap-2 p-6 text-center">
      <title>{pageTitle(title)}</title>
      <Illustration art="notFound" className="mb-3 w-56" />
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </div>
  )
}

/** Catches crashes and files that are gone after an update. The menu stays usable. */
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  render() {
    if (!this.state.failed) return this.props.children
    return <ErrorPage title="This page did not load"><p className="mb-3 text-muted-foreground">Your saved data is safe. Load the page again to continue.</p><Button onClick={() => location.reload()}>Load again</Button></ErrorPage>
  }
}
