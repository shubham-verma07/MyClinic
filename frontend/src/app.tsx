import { Link, Navigate, Route, Routes } from 'react-router'
import { Button } from '@/components/ui/button'
import { ClinicShell, DoorPage, PlatformShell, RequirePermission, RequireSession } from '@/components/shell'
import { homePath, useSession } from '@/lib/session'
import { AccountPage, ClinicChooser } from '@/pages/account'
import { ClinicActivity, PlatformActivity } from '@/pages/activity'
import { BranchesPage } from '@/pages/clinic/branches'
import { CalendarPage } from '@/pages/clinic/calendar'
import { DoctorPage, MyDoctorPage } from '@/pages/clinic/doctor'
import { DoctorsPage } from '@/pages/clinic/doctors'
import { HolidaysPage } from '@/pages/clinic/holidays'
import { HoursPage } from '@/pages/clinic/hours'
import { LeavePage } from '@/pages/clinic/leave'
import { ClinicOverview } from '@/pages/clinic/overview'
import { ClinicProfilePage } from '@/pages/clinic/profile'
import { StaffPage } from '@/pages/clinic/staff'
import { LoginPage } from '@/pages/login'
import { ForgotPasswordPage, InvitationPage, ResetPasswordPage, VerifyEmailPage } from '@/pages/one-time-links'
import { ClinicDetailPage } from '@/pages/platform/clinic-detail'
import { ClinicsPage } from '@/pages/platform/clinics'
import { PlatformOverview } from '@/pages/platform/overview'

const Home = () => <Navigate to={homePath(useSession())} replace />

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/invite" element={<InvitationPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route element={<RequireSession />}>
        <Route index element={<Home />} />
        <Route path="/clinics" element={<ClinicChooser />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/platform" element={<PlatformShell />}>
          <Route index element={<PlatformOverview />} />
          <Route path="clinics" element={<ClinicsPage />} />
          <Route path="clinics/:id" element={<ClinicDetailPage />} />
          <Route path="activity" element={<PlatformActivity />} />
        </Route>
        <Route path="/c/:clinicId" element={<ClinicShell />}>
          <Route index element={<ClinicOverview />} />
          <Route path="calendar" element={<CalendarPage />} />
          <Route path="me" element={<MyDoctorPage />} />
          <Route element={<RequirePermission permission="doctor:read-all" />}><Route path="doctors" element={<DoctorsPage />} /></Route>
          <Route path="doctors/:doctorId" element={<DoctorPage />} />
          <Route path="doctors/:doctorId/hours" element={<HoursPage />} />
          <Route path="leave" element={<LeavePage />} />
          <Route path="holidays" element={<HolidaysPage />} />
          <Route path="branches" element={<BranchesPage />} />
          <Route path="staff" element={<StaffPage />} />
          <Route path="profile" element={<ClinicProfilePage />} />
          <Route element={<RequirePermission permission="audit:read" />}><Route path="activity" element={<ClinicActivity />} /></Route>
        </Route>
      </Route>
      <Route path="*" element={
        <DoorPage title="This page does not exist"><Button asChild><Link to="/">Go to the start page</Link></Button></DoorPage>
      } />
    </Routes>
  )
}
