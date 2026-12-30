import {
  Bell,
  Building2,
  CalendarCog,
  ChevronRight,
  CreditCard,
  GitBranch,
  History,
  MessageSquareText,
  ShieldCheck,
  SlidersHorizontal,
  UserCog,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { PageHeader, Panel } from '@/components/common'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useClinic } from '@/lib/session'
import { RulesDialog } from './doctors'

const rowClass =
  'flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset'

interface SettingEntry {
  key: string
  icon: LucideIcon
  title: string
  description: string
  to?: string
  onClick?: () => void
}

function SettingRow({ entry }: { entry: SettingEntry }) {
  const Icon = entry.icon
  const inner: ReactNode = (
    <>
      <span
        aria-hidden
        className="grid size-10 shrink-0 place-content-center rounded-xl border border-primary/15 bg-ok/65 text-primary"
      >
        <Icon className="size-4.5" strokeWidth={1.75} />
      </span>
      <span className="min-w-0 grow">
        <span className="block font-heading text-sm font-bold text-foreground sm:text-[0.9375rem]">{entry.title}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground sm:text-sm">{entry.description}</span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </>
  )
  return (
    <li>
      {entry.to ? (
        <Link to={entry.to} className={rowClass}>{inner}</Link>
      ) : (
        <button type="button" className={rowClass} onClick={entry.onClick}>{inner}</button>
      )}
    </li>
  )
}

/** Organized settings directory filtered to the signed-in user's permissions. */
export function SettingsPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const [rules, setRules] = useState(false)
  const edits = clinic.can('clinic:update')

  const groups: { title: string; description: string; items: SettingEntry[] }[] = [
    {
      title: 'General & Clinic Profile',
      description: 'Identity, contact details, and physical locations',
      items: [
        {
          key: 'profile',
          icon: Building2,
          title: 'Clinic profile',
          description: edits ? 'Name, contact details, address and time zone' : 'Contact details and address (read-only for your role)',
          to: `${base}/profile`,
        },
        ...(clinic.can('branch:manage') ? [{
          key: 'branches',
          icon: GitBranch,
          title: 'Branches',
          description: 'Places where patients visit your clinic',
          to: `${base}/branches`,
        }] : []),
      ],
    },
    {
      title: 'Team & Scheduling',
      description: 'Roles, permissions, and appointment policies',
      items: [
        ...(clinic.can('staff:manage') ? [{
          key: 'staff',
          icon: Users,
          title: 'Users and roles',
          description: 'Manage clinic access, doctor profiles, and individual approval rights',
          to: `${base}/staff`,
        }] : []),
        ...(edits ? [{
          key: 'rules',
          icon: SlidersHorizontal,
          title: 'Scheduling rules',
          description: 'Approval expiry, reschedule policies, appointment types, and doctor self-service',
          onClick: () => setRules(true),
        }] : []),
        {
          key: 'queue-settings',
          icon: SlidersHorizontal,
          title: 'Queue & TV display settings',
          description: edits ? 'Token prefixes, daily reset, room numbers, wait estimates, and TV display links' : 'View token prefixes, rooms, and TV display preferences',
          to: `${base}/settings/queue`,
        },
        {
          key: 'billing',
          icon: CreditCard,
          title: 'Plan & usage',
          description: 'Current subscription plan, limits, and live clinic usage',
          to: `${base}/settings/billing`,
        },
      ],
    },
    {
      title: 'Channels & Integrations',
      description: 'Messaging, calendar sync, and automated reminders',
      items: [
        ...(edits ? [{
          key: 'notifications',
          icon: Bell,
          title: 'Notifications & automation',
          description: 'Reminder rules, message templates, delivery logs, and Email/SMS providers',
          to: `${base}/settings/notifications`,
        }] : []),
        ...(clinic.roles.includes('DOCTOR') ? [{
          key: 'my-cal',
          icon: CalendarCog,
          title: 'My Google Calendar',
          description: 'Connect your personal Google Calendar for two-way availability sync',
          to: `${base}/settings/calendar`,
        }] : []),
        ...(clinic.can('doctor:manage') ? [{
          key: 'clinic-cal',
          icon: CalendarCog,
          title: 'Google Calendar (clinic)',
          description: 'Monitor doctor connections, sync health, jobs, and schedule conflicts',
          to: `${base}/integrations/google-calendar`,
        }] : []),
        ...(clinic.can('doctor:manage') ? [{
          key: 'whatsapp',
          icon: MessageSquareText,
          title: 'WhatsApp integration',
          description: 'OpenWA QR device pairing, webhook health, and consent-checked logs',
          to: `${base}/integrations/whatsapp`,
        }] : []),
      ],
    },
    {
      title: 'Privacy, Security & Audit',
      description: 'Consent governance, account security, and activity logs',
      items: [
        ...(clinic.can('privacy:manage') ? [{
          key: 'privacy',
          icon: ShieldCheck,
          title: 'Privacy & data',
          description: 'Published consent notices, retention rules, and patient erasure requests',
          to: `${base}/settings/privacy`,
        }] : []),
        ...(clinic.can('audit:read') ? [{
          key: 'audit',
          icon: History,
          title: 'Audit logs',
          description: 'Chronological record of clinic, branch, staff, and scheduling changes',
          to: `${base}/activity`,
        }] : []),
        {
          key: 'account',
          icon: UserCog,
          title: 'My account & security',
          description: 'Your name, password, two-step verification, and signed-in devices',
          to: '/account',
        },
      ],
    },
  ]

  return (
    <>
      <PageHeader title="Settings" note={`Configure ${clinic.name}, connected channels, and privacy controls.`} art="reception" />
      <div className="grid max-w-4xl gap-6">
        {groups.filter((g) => g.items.length > 0).map((group) => (
          <Panel key={group.title} title={group.title} description={group.description} className="overflow-hidden">
            <ul className="divide-y divide-border">
              {group.items.map((entry) => <SettingRow key={entry.key} entry={entry} />)}
            </ul>
          </Panel>
        ))}
      </div>
      <Dialog open={rules} onOpenChange={setRules}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          {rules && <RulesDialog clinicId={clinic.id} onDone={() => setRules(false)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}
