import { Empty, PageHeader, Panel } from '@/components/common'

export function AppointmentPage() {
  return (
    <>
      <PageHeader title="Appointment" art="calendar" />
      <Panel>
        <Empty>Appointment details will appear here.</Empty>
      </Panel>
    </>
  )
}
