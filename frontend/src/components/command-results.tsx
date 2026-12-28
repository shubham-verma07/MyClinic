import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate, useParams } from 'react-router'
import { ClinicIcon, DoctorIcon, type IconType } from '@/components/icons'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { api } from '@/lib/api'
import { useDoctorNames } from '@/lib/schedule'
import { useSession } from '@/lib/session'
import type { ClinicListItem, Page } from '@/lib/types'

/** Default export: loaded when somebody opens the search for the first time. */
export default function CommandResults({ pages, onDone }: { pages: { to: string; label: string; icon: IconType }[]; onDone: () => void }) {
  const navigate = useNavigate()
  const { clinics } = useSession()
  const { clinicId = '' } = useParams()
  const onPlatform = useLocation().pathname.startsWith('/platform')
  const doctors = useDoctorNames(clinicId, clinics.some((c) => c.id === clinicId && c.status === 'ACTIVE' && c.permissions.includes('doctor:read-all')))
  // shortcut: the newest 100 clinics, search on the server once there are more
  const registry = useQuery({ queryKey: ['platform-clinics', 'names'], enabled: onPlatform, queryFn: () => api<Page<ClinicListItem>>('/platform/clinics?pageSize=100') })
  const item = (to: string, label: string, Icon: IconType) => (
    <CommandItem key={to} value={`${label} ${to}`} keywords={[label]} onSelect={() => { onDone(); navigate(to) }} className="min-h-10 text-base"><Icon className="text-muted-foreground" />{label}</CommandItem>
  )
  const places = onPlatform ? (registry.data?.items ?? []).map((c) => item(`/platform/clinics/${c.id}`, c.name, ClinicIcon))
    : clinics.filter((c) => c.id !== clinicId).map((c) => item(`/c/${c.id}`, c.name, ClinicIcon))
  const doctorItems = Object.entries(doctors).map(([id, name]) => item(`/c/${clinicId}/doctors/${id}`, name, DoctorIcon))
  return (
    <Command filter={(_, search, label) => (label?.join(' ').toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0)}>
      <CommandInput placeholder="Page, doctor or clinic" aria-label="Search" />
      <CommandList>
        <CommandEmpty>Nothing matches. Check the spelling.</CommandEmpty>
        <CommandGroup heading="Pages">{pages.map((p) => item(p.to, p.label, p.icon))}</CommandGroup>
        {doctorItems.length > 0 && <CommandGroup heading="Doctors">{doctorItems}</CommandGroup>}
        {places.length > 0 && <CommandGroup heading="Clinics">{places}</CommandGroup>}
      </CommandList>
    </Command>
  )
}
