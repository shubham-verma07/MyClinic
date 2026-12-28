import { lazy, Suspense } from 'react'
import { Link, Navigate, Route, Routes } from 'react-router'
import { Button } from '@/components/ui/button'
import { ClinicShell, ErrorPage, PlatformShell, RequirePermission, RequireSession } from '@/components/shell'
import { homePath, useSession } from '@/lib/session'
import { LoginPage } from '@/pages/login'

// Only the sign-in page comes with the first load, the rest when somebody opens it
const ClinicActivity = lazy(() => import('@/pages/activity').then((p) => ({ default: p.ClinicActivity })))
const PlatformActivity = lazy(() => import('@/pages/activity').then((p) => ({ default: p.PlatformActivity })))
const AppointmentPage = lazy(() => import('@/pages/clinic/appointment').then((p) => ({ default: p.AppointmentPage })))
const AppointmentsPage = lazy(() => import('@/pages/clinic/appointments').then((p) => ({ default: p.AppointmentsPage })))
const ApprovalsPage = lazy(() => import('@/pages/clinic/approvals').then((p) => ({ default: p.ApprovalsPage })))
const BranchesPage = lazy(() => import('@/pages/clinic/branches').then((p) => ({ default: p.BranchesPage })))
const CalendarPage = lazy(() => import('@/pages/clinic/calendar').then((p) => ({ default: p.CalendarPage })))
const DoctorPage = lazy(() => import('@/pages/clinic/doctor').then((p) => ({ default: p.DoctorPage })))
const MyDoctorPage = lazy(() => import('@/pages/clinic/doctor').then((p) => ({ default: p.MyDoctorPage })))
const DoctorsPage = lazy(() => import('@/pages/clinic/doctors').then((p) => ({ default: p.DoctorsPage })))
const HolidaysPage = lazy(() => import('@/pages/clinic/holidays').then((p) => ({ default: p.HolidaysPage })))
const HoursPage = lazy(() => import('@/pages/clinic/hours').then((p) => ({ default: p.HoursPage })))
const LeavePage = lazy(() => import('@/pages/clinic/leave').then((p) => ({ default: p.LeavePage })))
const ClinicOverview = lazy(() => import('@/pages/clinic/overview').then((p) => ({ default: p.ClinicOverview })))
const ClinicProfilePage = lazy(() => import('@/pages/clinic/profile').then((p) => ({ default: p.ClinicProfilePage })))
const PatientPage = lazy(() => import('@/pages/clinic/patient').then((p) => ({ default: p.PatientPage })))
const PatientsPage = lazy(() => import('@/pages/clinic/patients').then((p) => ({ default: p.PatientsPage })))
const SettingsPage = lazy(() => import('@/pages/clinic/settings').then((p) => ({ default: p.SettingsPage })))
const StaffPage = lazy(() => import('@/pages/clinic/staff').then((p) => ({ default: p.StaffPage })))
const ClinicDetailPage = lazy(() => import('@/pages/platform/clinic-detail').then((p) => ({ default: p.ClinicDetailPage })))
const ClinicsPage = lazy(() => import('@/pages/platform/clinics').then((p) => ({ default: p.ClinicsPage })))
const PlatformOverview = lazy(() => import('@/pages/platform/overview').then((p) => ({ default: p.PlatformOverview })))
const AccountPage = lazy(() => import('@/pages/account').then((p) => ({ default: p.AccountPage })))
const ClinicChooser = lazy(() => import('@/pages/account').then((p) => ({ default: p.ClinicChooser })))
const ForgotPasswordPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.ForgotPasswordPage })))
const InvitationPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.InvitationPage })))
const ResetPasswordPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.ResetPasswordPage })))
const VerifyEmailPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.VerifyEmailPage })))

const Home = () => <Navigate to={homePath(useSession())} replace />

export function App() {
  return (
    <Suspense fallback={<div className="min-h-svh" role="status" aria-label="Loading" />}><Routes>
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
          <Route element={<RequirePermission permission="appointment:read" />}>
            <Route path="appointments" element={<AppointmentsPage />} />
            <Route path="appointments/:appointmentId" element={<AppointmentPage />} />
          </Route>
          <Route element={<RequirePermission permission="appointment:approve" />}>
            <Route path="approvals" element={<ApprovalsPage />} />
          </Route>
          <Route path="me" element={<MyDoctorPage />} />
          <Route element={<RequirePermission permission="doctor:read-all" />}><Route path="doctors" element={<DoctorsPage />} /></Route>
          <Route path="doctors/:doctorId" element={<DoctorPage />} />
          <Route path="doctors/:doctorId/hours" element={<HoursPage />} />
          <Route path="leave" element={<LeavePage />} />
          <Route path="holidays" element={<HolidaysPage />} />
          <Route path="branches" element={<BranchesPage />} />
          <Route path="staff" element={<StaffPage />} />
          <Route element={<RequirePermission permission="patient:read" />}>
            <Route path="patients" element={<PatientsPage />} />
            <Route path="patients/:patientId" element={<PatientPage />} />
          </Route>
          <Route path="settings" element={<SettingsPage />} />
          <Route path="profile" element={<ClinicProfilePage />} />
          <Route element={<RequirePermission permission="audit:read" />}><Route path="activity" element={<ClinicActivity />} /></Route>
        </Route>
      </Route>
      <Route path="*" element={
        <main><ErrorPage title="This page does not exist"><Button asChild className="mt-2"><Link to="/">Go to the start page</Link></Button></ErrorPage></main>
      } />
    </Routes></Suspense>
  )
}
