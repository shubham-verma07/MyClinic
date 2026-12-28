import { Empty, PageHeader, Panel } from '@/components/common'

export function AppointmentsPage() {
  return (
    <>
      <PageHeader title="Appointments" art="calendar" />
      <Panel>
        <Empty>Appointments will appear here.</Empty>
      </Panel>
    </>
  )
}
