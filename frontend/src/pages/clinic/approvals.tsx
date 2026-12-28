import { Empty, PageHeader, Panel } from '@/components/common'

export function ApprovalsPage() {
  return (
    <>
      <PageHeader title="Approvals" art="calendar" />
      <Panel>
        <Empty>Pending appointment approvals will appear here.</Empty>
      </Panel>
    </>
  )
}
