import {
  ArrowLeftRight, Building2, CalendarClock, CalendarDays, Check, ChevronsUpDown, History, LayoutDashboard, LogOut, MapPin, Menu, Moon, PanelLeftClose, PanelLeftOpen,
  PartyPopper, Plane, Stethoscope, Sun, Sunrise, UserRound, Users, type LucideIcon,
} from 'lucide-react'
import * as m from 'motion/react-m'
import { Component, Suspense, useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useParams } from 'react-router'
import { toast } from 'sonner'
import { CommandMenu } from '@/components/command-menu'
import { Empty } from '@/components/common'
import { ClinicMorning, LostRoad } from '@/components/illustrations'
import { Mark, Wordmark } from '@/components/logo'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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

interface NavItem { to: string; label: string; icon: LucideIcon; end?: boolean; /** Starts a new block of the menu */ block?: boolean }

const ring = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

function Nav({ items, narrow, onNavigate }: { items: NavItem[]; narrow?: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Main" className="grid gap-0.5">
      {items.map(({ to, label, icon: Icon, end, block }) => {
        const link = (
          <NavLink
            key={to} to={to} end={end} onClick={onNavigate}
            className={({ isActive }) => cn(
              ring, 'relative flex h-10 items-center gap-3 rounded-lg px-3 transition-colors max-lg:h-11', block && 'mt-4',
              isActive ? 'font-medium text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {({ isActive }) => <>
              {isActive && <m.span layoutId={onNavigate ? 'nav-drawer' : 'nav'} className="absolute inset-0 rounded-lg bg-ok" transition={TIMING.ui} />}
              <Icon aria-hidden className="relative size-5 shrink-0" /><span className={cn('relative truncate', narrow && 'sr-only')}>{label}</span>
            </>}
          </NavLink>
        )
        // The div is needed: asChild would turn the link's className function into text
        return narrow ? <Tooltip key={to}><TooltipTrigger asChild><div>{link}</div></TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip> : link
      })}
    </nav>
  )
}

function Shell({ place, nav, children }: { place: string; nav: NavItem[]; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [narrow, setNarrow] = useState(() => stored.get('sidebar') === 'narrow')
  const { pathname } = useLocation()
  const { dark, toggleTheme } = useTheme()
  const toggle = () => { stored.set('sidebar', narrow ? 'wide' : 'narrow'); setNarrow(!narrow) }
  const Fold = narrow ? PanelLeftOpen : PanelLeftClose

  return (
    <div className="min-h-svh lg:grid lg:grid-cols-[auto_minmax(0,1fr)]">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-card focus:p-3">Skip to content</a>
      <aside className={cn('sticky top-0 hidden h-svh flex-col gap-5 overflow-x-hidden overflow-y-auto border-r bg-card p-3 transition-[width] duration-200 lg:flex', narrow ? 'w-[4.25rem]' : 'w-60')}>
        <div className="flex h-10 shrink-0 items-center px-1.5">{narrow ? <><Mark /><span className="sr-only">{BRAND.name}</span></> : <Wordmark />}</div>
        <Nav items={nav} narrow={narrow} />
        <Button variant="ghost" className={cn('mt-auto h-10 gap-3 px-3 text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground', !narrow && 'justify-start')} aria-expanded={!narrow} onClick={toggle}>
          <Fold className="size-5" /><span className={cn(narrow && 'sr-only')}>{narrow ? 'Widen menu' : 'Narrow menu'}</span>
        </Button>
      </aside>
      <div className="min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-1.5 border-b bg-card px-3 sm:gap-2 lg:px-6">
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild><Button variant="ghost" size="icon" className="size-11 lg:hidden" aria-label="Open menu"><Menu className="size-5" /></Button></SheetTrigger>
            <SheetContent side="left" className="gap-5 overflow-y-auto p-3 pt-4 text-base">
              <SheetTitle className="flex h-10 items-center px-1.5"><Wordmark /></SheetTitle>
              <SheetDescription className="sr-only">Pages of this app</SheetDescription>
              <Nav items={nav} onNavigate={() => setOpen(false)} />
            </SheetContent>
          </Sheet>
          <PlaceSwitcher place={place} />
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            <CommandMenu pages={nav} />
            <Button variant="ghost" size="icon" className="max-sm:hidden" aria-label={dark ? 'Light theme' : 'Dark theme'} onClick={toggleTheme}>{dark ? <Sun className="size-5" /> : <Moon className="size-5" />}</Button>
            <ProfileMenu />
          </div>
        </header>
        <main id="content" tabIndex={-1} className="mx-auto max-w-[90rem] px-4 pt-6 pb-16 outline-none lg:px-8">
          <PageBoundary key={pathname}>
            <Suspense fallback={<PageSkeleton />}><m.div {...arrive}>{children}</m.div></Suspense>
          </PageBoundary>
        </main>
      </div>
    </div>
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
    <Shell place={PLATFORM} nav={[
      { to: '/platform', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/platform/clinics', label: 'Clinics', icon: Building2 },
      { to: '/platform/activity', label: 'Activity', icon: History },
    ]}>
      <Outlet />
    </Shell>
  )
}

const CLINIC_NAV: (NavItem & { needs: Permission; role?: Role })[] = [
  { to: '', label: 'Today', icon: Sunrise, end: true, needs: 'clinic:read' },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays, needs: 'doctor:read' },
  { to: '/me', label: 'My schedule', icon: CalendarClock, needs: 'schedule:request', role: 'DOCTOR' },
  { to: '/doctors', label: 'Doctors', icon: Stethoscope, block: true, needs: 'doctor:read-all' },
  { to: '/leave', label: 'Leave', icon: Plane, needs: 'doctor:read' },
  { to: '/holidays', label: 'Holidays', icon: PartyPopper, needs: 'doctor:read' },
  { to: '/branches', label: 'Branches', icon: MapPin, block: true, needs: 'branch:read' },
  { to: '/staff', label: 'Staff', icon: Users, needs: 'staff:read' },
  { to: '/profile', label: 'Clinic profile', icon: Building2, needs: 'clinic:read' },
  { to: '/activity', label: 'Activity', icon: History, needs: 'audit:read' },
]

export function ClinicShell() {
  const { clinicId } = useParams()
  const clinic = useSession().clinics.find((c) => c.id === clinicId)
  if (!clinic) return <Navigate to="/clinics" replace />
  const nav = CLINIC_NAV.filter((n) => clinic.permissions.includes(n.needs) && (!n.role || clinic.roles.includes(n.role))).map((n) => ({ ...n, to: `/c/${clinic.id}${n.to}` }))
  return (
    // key: switching clinics starts every page, form and filter afresh
    <Shell key={clinic.id} place={clinic.name} nav={clinic.status === 'ACTIVE' ? nav : []}>
      {clinic.status === 'ACTIVE' ? <Outlet /> : (
        <div className="rounded-xl border bg-card"><Empty>
          <h1 className="text-xl font-semibold text-foreground">{clinic.name} is suspended</h1>
          <p className="mt-1">Nobody can open its records until the {BRAND.admin} reactivates it. Contact support to sort this out.</p>
        </Empty></div>
      )}
    </Shell>
  )
}

export function RequirePermission({ permission }: { permission: Permission }) {
  const { clinicId } = useParams()
  const clinic = useSession().clinics.find((c) => c.id === clinicId)
  return clinic?.permissions.includes(permission) ? <Outlet /> : <Navigate to={`/c/${clinicId}`} replace />
}

/** Signed-out pages: the clinic in the morning beside the form, above it on small screens. */
export function DoorPage({ title, plate, children }: { title: string; plate?: string; children: ReactNode }) {
  return (
    <div className="grid min-h-svh bg-card max-lg:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,1.25fr)_minmax(26rem,1fr)]">
      <title>{pageTitle(title)}</title>
      <div className="relative h-56 overflow-hidden bg-scene sm:h-72 lg:h-auto"><ClinicMorning className="absolute inset-0 size-full" /></div>
      <main className="flex flex-col justify-center px-5 py-8 sm:px-10">
        <m.div {...arrive} className="mx-auto grid w-full max-w-sm gap-6 max-lg:mt-0 max-lg:mb-auto">
          {plate
            ? <div className="flex items-center gap-3"><Mark /><span className="min-w-0 font-heading text-lg font-semibold break-words">{plate}</span></div>
            : <div><Wordmark className="h-9" /><p lang="hi-Latn" className="mt-1 text-muted-foreground">{BRAND.tagline}</p></div>}
          <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
          {children}
        </m.div>
      </main>
    </div>
  )
}

/** Errors that end a page: a wrong address, or a part of the app that did not load. */
export function ErrorPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-[70svh] place-content-center justify-items-center gap-2 p-6 text-center">
      <title>{pageTitle(title)}</title>
      <LostRoad className="mb-3 h-52 max-w-full" />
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
