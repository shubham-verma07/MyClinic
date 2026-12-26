import { useQuery } from '@tanstack/react-query'
import { ClinicProfileForm } from '@/components/clinic-profile-form'
import { Loaded, PageHeader, Panel } from '@/components/common'
import { api } from '@/lib/api'
import { queryClient, refreshSession, useClinic } from '@/lib/session'
import type { ClinicProfile } from '@/lib/types'

export function ClinicProfilePage() {
  const clinic = useClinic()
  const queryKey = ['clinic', clinic.id, 'profile']
  const profile = useQuery({ queryKey, queryFn: () => api<ClinicProfile>('/clinic/profile', { clinicId: clinic.id }) })
  return (
    <>
      <PageHeader title="Clinic profile" />
      <Panel>
        <Loaded query={profile}>
          {(data) => (
            <ClinicProfileForm clinic={data} readOnly={!clinic.can('clinic:update')} onSave={async (body) => {
              const next = await api<ClinicProfile>('/clinic/profile', { method: 'PATCH', body, clinicId: clinic.id })
              queryClient.setQueryData(queryKey, next)
              void queryClient.invalidateQueries({ queryKey: ['clinic', clinic.id, 'dashboard'] })
              void queryClient.invalidateQueries({ queryKey: ['audit', clinic.id] })
              void refreshSession() // the nameplate and time zone come from the session
              return next
            }} />
          )}
        </Loaded>
      </Panel>
    </>
  )
}
