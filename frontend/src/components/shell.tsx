import { ChevronsUpDown, Menu } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useParams } from 'react-router'
import { toast } from 'sonner'
import { Empty } from '@/components/common'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { signOut, useSession, useSessionQuery } from '@/lib/session'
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

interface NavItem { to: string; label: string; end?: boolean }

function Shell({ plate, nav, children }: { plate: string; nav: NavItem[]; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const links = (
    <nav aria-label="Main" className="grid gap-1">
      {nav.map(({ to, label, end }) => (
        <NavLink
          key={to} to={to} end={end} onClick={() => setOpen(false)}
          className={({ isActive }) => cn(
            'flex min-h-11 items-center rounded-md px-4 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50',
            isActive && 'bg-card font-semibold text-primary hover:bg-card',
          )}
        >
          {label}
        </NavLink>
      ))}
    </nav>
  )
  const sign = <div className="nameplate px-5 py-4 text-xl leading-snug font-semibold break-words">{plate}</div>

  return (
    <div className="mx-auto min-h-svh max-w-7xl lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-card focus:p-3">Skip to content</a>
      <aside className="hidden p-5 lg:sticky lg:top-0 lg:flex lg:h-svh lg:flex-col lg:gap-6">
        {sign}{links}<div className="mt-auto"><AccountMenu /></div>
      </aside>
      <header className="flex items-center gap-3 p-4 lg:hidden">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild><Button variant="outline" size="icon" className="size-11" aria-label="Open menu"><Menu /></Button></SheetTrigger>
          <SheetContent side="left" className="gap-6 bg-background p-5 pt-14">
            <SheetTitle className="sr-only">Menu</SheetTitle>
            <SheetDescription className="sr-only">Pages and account</SheetDescription>
            {links}<div className="mt-auto"><AccountMenu /></div>
          </SheetContent>
        </Sheet>
        <div className="nameplate min-w-0 flex-1 truncate px-5 py-3 font-semibold">{plate}</div>
      </header>
      <main id="content" tabIndex={-1} className="min-w-0 px-4 pt-2 pb-16 outline-none lg:px-6 lg:pt-8">{children}</main>
    </div>
  )
}

function AccountMenu() {
  const { user, clinics } = useSession()
  const places = clinics.length + (user.isSuperAdmin ? 1 : 0)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="h-auto min-h-11 w-full justify-between bg-card text-left whitespace-normal">{user.fullName}<ChevronsUpDown className="text-muted-foreground" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuLabel className="font-normal break-all text-muted-foreground">{user.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {places > 1 && user.isSuperAdmin && <DropdownMenuItem asChild><Link to="/platform">Platform</Link></DropdownMenuItem>}
        {places > 1 && <DropdownMenuItem asChild><Link to="/clinics">Switch clinic</Link></DropdownMenuItem>}
        <DropdownMenuItem asChild><Link to="/account">My account</Link></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { signOut().catch((e: Error) => toast.error(e.message)) }}>Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function PlatformShell() {
  const { user, mfa } = useSession()
  if (!user.isSuperAdmin) return <Navigate to="/" replace />
  if (mfa.setupRequired) return <Navigate to="/account" replace />
  return (
    <Shell plate="Clinic Automation" nav={[
      { to: '/platform', label: 'Overview', end: true },
      { to: '/platform/clinics', label: 'Clinics' },
      { to: '/platform/activity', label: 'Activity' },
    ]}>
      <Outlet />
    </Shell>
  )
}

const CLINIC_NAV: (NavItem & { needs: Permission; role?: Role })[] = [
  { to: '', label: 'Overview', end: true, needs: 'clinic:read' },
  { to: '/calendar', label: 'Calendar', needs: 'doctor:read' },
  { to: '/me', label: 'My schedule', needs: 'schedule:request', role: 'DOCTOR' },
  { to: '/doctors', label: 'Doctors', needs: 'doctor:read-all' },
  { to: '/leave', label: 'Leave', needs: 'doctor:read' },
  { to: '/holidays', label: 'Holidays', needs: 'doctor:read' },
  { to: '/branches', label: 'Branches', needs: 'branch:read' },
  { to: '/staff', label: 'Staff', needs: 'staff:read' },
  { to: '/profile', label: 'Clinic profile', needs: 'clinic:read' },
  { to: '/activity', label: 'Activity', needs: 'audit:read' },
]

export function ClinicShell() {
  const { clinicId } = useParams()
  const clinic = useSession().clinics.find((c) => c.id === clinicId)
  if (!clinic) return <Navigate to="/clinics" replace />
  const nav = CLINIC_NAV.filter((n) => clinic.permissions.includes(n.needs) && (!n.role || clinic.roles.includes(n.role))).map((n) => ({ ...n, to: `/c/${clinic.id}${n.to}` }))
  return (
    // key: switching clinics starts every page, form and filter afresh
    <Shell key={clinic.id} plate={clinic.name} nav={clinic.status === 'ACTIVE' ? nav : []}>
      {clinic.status === 'ACTIVE' ? <Outlet /> : (
        <div className="rounded-lg border bg-card"><Empty>
          <h1 className="text-xl font-semibold text-foreground">{clinic.name} is suspended</h1>
          <p className="mt-1">Nobody can open its records until the platform team reactivates it. Contact support to sort this out.</p>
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

/** Signed-out pages: a two-tone clinic wall with the nameplate above the form. */
export function DoorPage({ title, plate = 'Clinic Automation', children }: { title: string; plate?: string; children: ReactNode }) {
  return (
    <main className="grid min-h-svh content-center justify-items-center bg-[linear-gradient(to_bottom,var(--background)_58%,#b9cfc4_58%)] p-4">
      <title>{`${title} | Clinic Automation`}</title>
      <div className="grid w-full max-w-md gap-4">
        <div className="nameplate px-8 py-6 text-center text-2xl leading-snug font-semibold break-words">{plate}</div>
        <div className="grid gap-5 rounded-lg border bg-card p-6 sm:p-8">
          <h1 className="text-xl font-semibold">{title}</h1>
          {children}
        </div>
      </div>
    </main>
  )
}
