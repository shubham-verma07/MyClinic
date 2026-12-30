import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { AddButton, ConfirmButton, EmptyState, Loaded, PageHeader, Panel } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import { formatAddress } from '@/lib/format'
import { blankToNull, changedValues, optionalText, phone, requiredText, showApiError } from '@/lib/forms'
import { queryClient, useClinic } from '@/lib/session'
import type { Branch } from '@/lib/types'

export const branchesQuery = (clinicId: string) => ({
  queryKey: ['clinic', clinicId, 'branches'], queryFn: () => api<Branch[]>('/clinic/branches', { clinicId }),
})

export function BranchesPage() {
  const clinic = useClinic()
  const branches = useQuery(branchesQuery(clinic.id))
  const [editing, setEditing] = useState<Branch | 'new' | null>(null)
  const canManage = clinic.can('branch:manage')

  async function save(id: string | null, body: Record<string, unknown>) {
    await api(id ? `/clinic/branches/${id}` : '/clinic/branches', { method: id ? 'PATCH' : 'POST', body, clinicId: clinic.id })
    void queryClient.invalidateQueries({ queryKey: ['audit', clinic.id] })
    await queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id] })
  }

  return (
    <>
      <PageHeader title="Branches" art="branch">{canManage && <AddButton label="Add Branch / Location" onClick={() => setEditing('new')} />}</PageHeader>
      <Panel>
        <Loaded query={branches}>
          {(list) => list.length === 0 ? <EmptyState art="branch" title="No branches yet" action={canManage && <AddButton label="Add Branch / Location" onClick={() => setEditing('new')} />}>A branch is a place where patients visit you.</EmptyState> : (
            <ul className="divide-y">
              {list.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="min-w-0">
                    <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                      {b.name}{!b.isActive && <span className="rounded bg-secondary px-2 py-0.5 text-sm font-medium">Closed</span>}
                    </h2>
                    <p className="text-muted-foreground">{formatAddress(b) || 'No address yet'}</p>
                    <p className="text-muted-foreground">{b.phone && `${b.phone}, `}{b.staffCount} staff</p>
                  </div>
                  {canManage && (
                    <div className="flex gap-2">
                      <Button variant="outline" aria-label={`Edit ${b.name}`} onClick={() => setEditing(b)}>Edit</Button>
                      {b.isActive ? (
                        <ConfirmButton
                          key="close" destructive label="Close" confirm="Close branch" done="Branch closed" title={`Close ${b.name}?`}
                          description="It stays in your records and you can reopen it later." action={() => save(b.id, { isActive: false })}
                        />
                      ) : (
                        <ConfirmButton
                          key="reopen" label="Reopen" confirm="Reopen branch" done="Branch reopened" title={`Reopen ${b.name}?`}
                          description="It counts as an open branch again." action={() => save(b.id, { isActive: true })}
                        />
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Loaded>
      </Panel>
      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null) }}>
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          {editing && <BranchForm branch={editing === 'new' ? null : editing} save={save} onDone={() => setEditing(null)} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

const schema = z.object({
  name: requiredText('a branch name', 120), phone, addressLine: optionalText(255), city: optionalText(100), state: optionalText(100), postalCode: optionalText(12),
})

function BranchForm({ branch, save, onDone }: {
  branch: Branch | null; save: (id: string | null, body: Record<string, unknown>) => Promise<void>; onDone: () => void
}) {
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: {
      name: branch?.name ?? '', phone: branch?.phone ?? '', addressLine: branch?.addressLine ?? '', city: branch?.city ?? '',
      state: branch?.state ?? '', postalCode: branch?.postalCode ?? '',
    },
  })
  const { dirtyFields } = form.formState
  const submit = form.handleSubmit(async (values) => {
    try {
      const body = branch ? changedValues(dirtyFields, values) : blankToNull(values)
      if (Object.keys(body).length > 0) await save(branch?.id ?? null, body)
      toast.success(branch ? 'Branch saved' : 'Branch added')
      onDone()
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
      <DialogHeader className="sm:col-span-2">
        <DialogTitle>{branch ? `Edit ${branch.name}` : 'Add branch'}</DialogTitle>
        <DialogDescription className="sr-only">Branch name and contact details</DialogDescription>
      </DialogHeader>
      <div className="empty:hidden sm:col-span-2"><FormError form={form} /></div>
      <TextField form={form} name="name" label="Branch name" autoComplete="off" />
      <TextField form={form} name="phone" label="Phone (optional)" type="tel" autoComplete="off" />
      <TextField form={form} name="addressLine" label="Address (optional)" className="sm:col-span-2" autoComplete="off" />
      <TextField form={form} name="city" label="City (optional)" autoComplete="off" />
      <TextField form={form} name="state" label="State (optional)" autoComplete="off" />
      <TextField form={form} name="postalCode" label="PIN code (optional)" inputMode="numeric" autoComplete="off" />
      <DialogFooter className="sm:col-span-2"><SubmitButton form={form} busy="Saving…">{branch ? 'Save branch' : 'Add branch'}</SubmitButton></DialogFooter>
    </form>
  )
}
