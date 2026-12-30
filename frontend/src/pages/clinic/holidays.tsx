import { zodResolver } from '@hookform/resolvers/zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { AddButton, Chip, ConfirmButton, Empty, Filter, Loaded, PageHeader, Pager, Panel } from '@/components/common'
import { CheckboxField, FormError, SelectField, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api, query } from '@/lib/api'
import { optionalText, requiredText, showApiError } from '@/lib/forms'
import { formatDay, scheduleChanged, todayIn } from '@/lib/schedule'
import { useClinic } from '@/lib/session'
import type { Holiday, Page } from '@/lib/types'
import { branchesQuery } from './branches'

export function HolidaysPage() {
  const clinic = useClinic()
  const clinicId = clinic.id
  const thisYear = Number(todayIn(clinic.timezone).slice(0, 4))
  const [year, setYear] = useState(String(thisYear))
  const [branchId, setBranchId] = useState('')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<Holiday | 'new' | null>(useSearchParams()[0].has('add') ? 'new' : null)
  const branches = useQuery(branchesQuery(clinicId))
  const canManage = clinic.can('holiday:manage')
  const holidays = useQuery({
    queryKey: ['clinic', clinicId, 'holidays', year, branchId, page], placeholderData: keepPreviousData,
    queryFn: () => api<Page<Holiday>>(`/holidays${query({ year, branchId, page, pageSize: 50 })}`, { clinicId }),
  })
  const send = async (id: string, method: 'PATCH' | 'DELETE', body?: object) => {
    await api(`/holidays/${id}`, { method, body, clinicId })
    await scheduleChanged(clinicId)
  }
  // Repeating holidays keep the year they started in; people think of the day in the year they look at
  const shown = (h: Holiday) => (h.isAnnual && year ? `${year}${h.date.slice(4)}` : h.date)

  return (
    <>
      <PageHeader title="Holidays" art="calendar">{canManage && <AddButton label="Add Holiday" onClick={() => setEditing('new')} />}</PageHeader>
      <div className="mb-4 flex flex-wrap gap-3">
        <Filter label="Year" all="All years" options={Object.fromEntries([-1, 0, 1, 2].map((n) => [thisYear + n, String(thisYear + n)]))} value={year} onChange={(v) => { setYear(v); setPage(1) }} />
        <Filter label="Branch" all="All branches" options={Object.fromEntries((branches.data ?? []).map((b) => [b.id, b.name]))} value={branchId} onChange={(v) => { setBranchId(v); setPage(1) }} />
      </div>
      <Panel>
        <Loaded query={holidays}>
          {(data) => data.items.length === 0 ? <Empty>No holidays {year ? `in ${year}` : 'yet'}.{canManage && ' Add the days on which nobody can book.'}</Empty> : (
            <>
              <ul className="divide-y">
                {[...data.items].sort((a, b) => shown(a).localeCompare(shown(b))).map((h) => (
                  <li key={h.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
                    <div className="min-w-0 basis-60 grow">
                      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">{h.name}{!h.isActive && <Chip tone="bg-secondary">Switched off</Chip>}</h2>
                      <p>{formatDay(shown(h))}{h.isAnnual && ', every year'}</p>
                      <p className="break-words text-muted-foreground">{h.branch ? `Only ${h.branch.name}` : 'Whole clinic'}{h.description && `. ${h.description}`}</p>
                    </div>
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        <Button variant="outline" aria-label={`Edit ${h.name}`} onClick={() => setEditing(h)}>Edit</Button>
                        {h.isActive ? (
                          <ConfirmButton
                            key="off" label="Switch off" confirm="Switch off" done="Holiday switched off" title={`Switch off ${h.name}?`}
                            description="Doctors with working hours on this day can be booked again. You can switch it back on." action={() => send(h.id, 'PATCH', { isActive: false })}
                          />
                        ) : (
                          <ConfirmButton
                            key="on" label="Switch on" confirm="Switch on" done="Holiday switched on" title={`Switch on ${h.name}?`}
                            description="Nobody can book on this day any more. Existing appointments are listed as appointments to move." action={() => send(h.id, 'PATCH', { isActive: true })}
                          />
                        )}
                        <ConfirmButton
                          destructive label="Delete" confirm="Delete holiday" done="Holiday deleted" title={`Delete ${h.name}?`}
                          description="It also disappears from past calendars. To keep it on the list, switch it off instead." action={() => send(h.id, 'DELETE')}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          {editing && <HolidayForm clinicId={clinicId} holiday={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

const ALL = 'ALL'
const schema = z.object({
  name: requiredText('a name', 120), date: z.string().min(1, 'Choose a date.'), branchId: z.string(), isAnnual: z.boolean(), description: optionalText(500),
})

function HolidayForm({ clinicId, holiday, onDone }: { clinicId: string; holiday: Holiday | null; onDone: () => void }) {
  const branches = useQuery(branchesQuery(clinicId))
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { name: holiday?.name ?? '', date: holiday?.date ?? '', branchId: holiday?.branch?.id ?? ALL, isAnnual: holiday?.isAnnual ?? false, description: holiday?.description ?? '' },
  })
  const submit = form.handleSubmit(async (v) => {
    try {
      await api(`/holidays${holiday ? `/${holiday.id}` : ''}`, {
        method: holiday ? 'PATCH' : 'POST', clinicId, body: { ...v, branchId: v.branchId === ALL ? null : v.branchId, description: v.description || null },
      })
      await scheduleChanged(clinicId)
      toast.success(holiday ? 'Holiday saved' : 'Holiday added')
      onDone()
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{holiday ? `Edit ${holiday.name}` : 'Add holiday'}</DialogTitle>
        <DialogDescription>Nobody can book on this day. Existing appointments are not cancelled.</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      <TextField form={form} name="name" label="Name" autoComplete="off" />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField form={form} name="date" label="Date" type="date" />
        <SelectField form={form} name="branchId" label="Where?" options={{ [ALL]: 'Whole clinic', ...Object.fromEntries((branches.data ?? []).map((b) => [b.id, `Only ${b.name}`])) }} />
      </div>
      <CheckboxField form={form} name="isAnnual" label="Repeat every year on this date" />
      <TextField form={form} name="description" label="Description (optional)" autoComplete="off" />
      <DialogFooter><SubmitButton form={form} busy="Saving…">{holiday ? 'Save holiday' : 'Add holiday'}</SubmitButton></DialogFooter>
    </form>
  )
}
