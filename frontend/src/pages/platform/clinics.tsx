import { zodResolver } from '@hookform/resolvers/zod'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'
import { Empty, EmptyState, Filter, LinkDialog, Loaded, PageHeader, Pager, Panel, SearchBox, Status, type IssuedLink } from '@/components/common'
import { FormError, SubmitButton, TextField } from '@/components/form'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { api, query } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { blankToNull, email, optionalText, phone, requiredText, showApiError } from '@/lib/forms'
import { queryClient } from '@/lib/session'
import type { ClinicDetail, ClinicListItem, OneTimeLink, Page } from '@/lib/types'

export function ClinicsPage() {
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [issued, setIssued] = useState<IssuedLink | null>(null)
  const clinics = useQuery({
    queryKey: ['platform-clinics', search, status, page],
    queryFn: () => api<Page<ClinicListItem>>(`/platform/clinics${query({ search, status, page })}`),
    placeholderData: keepPreviousData,
  })
  const setRegistering = (on: boolean) => setParams(on ? { register: '' } : {}, { replace: true })

  return (
    <>
      <PageHeader title="Clinics" art="clinic"><Button onClick={() => setRegistering(true)}>Add clinic</Button></PageHeader>
      <div className="mb-4 flex flex-wrap gap-3">
        <SearchBox label="Search by name or city" onSearch={(text) => { setSearch(text); setPage(1) }} />
        <Filter label="Status" all="All statuses" options={{ ACTIVE: 'Active', SUSPENDED: 'Paused' }} value={status} onChange={(v) => { setStatus(v); setPage(1) }} />
      </div>
      <Panel>
        <Loaded query={clinics}>
          {(data) => data.items.length === 0 ? (
            search || status ? <Empty>No clinic matches these filters.</Empty>
              : <EmptyState art="noClinics" title="No clinics yet" action={<Button onClick={() => setRegistering(true)}>Add the first clinic</Button>}>Its admin gets an invitation and sets up branches and staff.</EmptyState>
          ) : (
            <>
              <Table className="text-base">
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">Clinic</TableHead>
                    <TableHead className="hidden md:table-cell">City</TableHead>
                    <TableHead className="hidden text-right md:table-cell">Branches</TableHead>
                    <TableHead className="hidden text-right md:table-cell">Staff</TableHead>
                    <TableHead className="hidden lg:table-cell">Added</TableHead>
                    <TableHead className="pr-5">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="py-3 pl-5 whitespace-normal">
                        <Link to={`/platform/clinics/${c.id}`} className="font-medium text-primary underline-offset-4 hover:underline">{c.name}</Link>
                        <span className="block text-sm text-muted-foreground md:hidden">{[c.city, `${c.branchCount} ${c.branchCount === 1 ? 'branch' : 'branches'}`, `${c.staffCount} staff`].filter(Boolean).join(', ')}</span>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">{c.city}</TableCell>
                      <TableCell className="hidden text-right tabular-nums md:table-cell">{c.branchCount}</TableCell>
                      <TableCell className="hidden text-right tabular-nums md:table-cell">{c.staffCount}</TableCell>
                      <TableCell className="hidden lg:table-cell">{formatDate(c.createdAt)}</TableCell>
                      <TableCell className="pr-5"><Status value={c.status} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Pager data={data} onPage={setPage} />
            </>
          )}
        </Loaded>
      </Panel>
      <Dialog open={params.has('register')} onOpenChange={setRegistering}>
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          <RegisterForm onDone={(link) => { setRegistering(false); setIssued(link) }} />
        </DialogContent>
      </Dialog>
      <LinkDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  )
}

const schema = z.object({
  name: requiredText('the clinic name', 160),
  slug: z.string().trim().min(3, 'Use at least 3 characters.').max(63, 'Use at most 63 characters.')
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower-case letters, digits and single hyphens.'),
  city: optionalText(100),
  phone,
  adminName: requiredText("the admin's name", 160),
  adminEmail: email,
})

const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 63).replace(/^-|-$/g, '')

function RegisterForm({ onDone }: { onDone: (link: IssuedLink) => void }) {
  const form = useForm({
    resolver: zodResolver(schema), defaultValues: { name: '', slug: '', city: '', phone: '', adminName: '', adminEmail: '' },
  })
  const { dirtyFields } = form.formState
  // Suggest a short name until the person types their own.
  form.register('name', { onChange: (e) => { if (!dirtyFields.slug) form.setValue('slug', slugify(e.target.value)) } })
  const submit = form.handleSubmit(async ({ adminName, adminEmail, ...clinic }) => {
    try {
      const result = await api<{ clinic: ClinicDetail; invitation: OneTimeLink }>('/platform/clinics', {
        method: 'POST', body: { ...blankToNull(clinic), admin: { displayName: adminName, email: adminEmail } },
      })
      void queryClient.invalidateQueries({ queryKey: ['platform-clinics'] })
      void queryClient.invalidateQueries({ queryKey: ['platform-dashboard'] })
      toast.success(`${result.clinic.name} added`)
      onDone({ kind: 'invitation', person: adminName, link: result.invitation })
    } catch (error) { showApiError(form, error) }
  })
  return (
    <form onSubmit={submit} noValidate className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Add clinic</DialogTitle>
        <DialogDescription>You get an invitation link for the first admin, who then sets up branches and staff.</DialogDescription>
      </DialogHeader>
      <FormError form={form} />
      <TextField form={form} name="name" label="Clinic name" autoComplete="off" />
      <TextField form={form} name="slug" label="Short name" autoComplete="off" hint="Unique and permanent, for example sunrise-family." />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField form={form} name="city" label="City (optional)" autoComplete="off" />
        <TextField form={form} name="phone" label="Phone (optional)" type="tel" autoComplete="off" />
        <TextField form={form} name="adminName" label="First admin's name" autoComplete="off" />
        <TextField form={form} name="adminEmail" label="First admin's email" type="email" autoComplete="off" />
      </div>
      <DialogFooter><SubmitButton form={form} busy="Adding…">Add clinic</SubmitButton></DialogFooter>
    </form>
  )
}
