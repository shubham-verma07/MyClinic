import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { PageHeader } from '@/components/common'
import { AccountIcon, BranchIcon, ClinicIcon, ScheduleIcon, StaffIcon, type IconType } from '@/components/icons'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useClinic } from '@/lib/session'
import { RulesDialog } from './doctors'

const row = 'flex w-full cursor-pointer items-center gap-4 py-4 text-left outline-none transition-colors hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50'

/** The way to everything that can be set, limited to what this person may open. */
export function SettingsPage() {
  const clinic = useClinic()
  const base = `/c/${clinic.id}`
  const [rules, setRules] = useState(false)
  const edits = clinic.can('clinic:update')
  const body = (Icon: IconType, title: string, text: string) => (
    <><Icon className="size-8 shrink-0 text-primary" /><span className="min-w-0 grow"><span className="block font-heading text-lg font-bold">{title}</span><span className="block text-muted-foreground">{text}</span></span><ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" /></>
  )
  return (
    <>
      <PageHeader title="Settings" note={clinic.name} />
      <ul className="max-w-3xl divide-y border-y">
        <li><Link to={`${base}/profile`} className={row}>{body(ClinicIcon, 'Clinic profile', edits ? 'Name, contact details, address and time zone' : 'Contact details and address. Only admins can change them')}</Link></li>
        {clinic.can('branch:manage') && <li><Link to={`${base}/branches`} className={row}>{body(BranchIcon, 'Branch details', 'Places where patients visit you')}</Link></li>}
        {clinic.can('staff:manage') && <li><Link to={`${base}/staff`} className={row}>{body(StaffIcon, 'People and roles', 'Who has access, and to what')}</Link></li>}
        {edits && <li><button type="button" className={row} onClick={() => setRules(true)}>{body(ScheduleIcon, 'Scheduling rules', 'Whether doctors decide about their own hours and leave')}</button></li>}
        <li><Link to="/account" className={row}>{body(AccountIcon, 'My account', 'Your name, password, two-step sign-in and devices')}</Link></li>
      </ul>
      <Dialog open={rules} onOpenChange={setRules}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">{rules && <RulesDialog clinicId={clinic.id} onDone={() => setRules(false)} />}</DialogContent>
      </Dialog>
    </>
  )
}
