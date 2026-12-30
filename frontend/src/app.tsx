import { lazy, Suspense } from 'react'
import { Link, Navigate, Route, Routes } from 'react-router'
import { Button } from '@/components/ui/button'
import { ClinicShell, ErrorPage, PlatformShell, RequirePermission, RequireSession } from '@/components/shell'
import { homePath, useSessionQuery } from '@/lib/session'
import { LoginPage } from '@/pages/login'

// Only sign-in loads upfront; landing page and workspace routes split cleanly by chunk
const LandingPage = lazy(() => import('@/pages/landing').then((p) => ({ default: p.LandingPage })))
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
const GoogleCalendarAdminPage = lazy(() => import('@/pages/clinic/google-calendar-admin').then((p) => ({ default: p.GoogleCalendarAdminPage })))
const GoogleCalendarSettingsPage = lazy(() => import('@/pages/clinic/google-calendar-settings').then((p) => ({ default: p.GoogleCalendarSettingsPage })))
const NotificationsAdminPage = lazy(() => import('@/pages/clinic/notifications-admin').then((p) => ({ default: p.NotificationsAdminPage })))
const ClinicNotificationsPage = lazy(() => import('@/pages/notifications').then((p) => ({ default: p.ClinicNotificationsPage })))
const PlatformNotificationsPage = lazy(() => import('@/pages/notifications').then((p) => ({ default: p.PlatformNotificationsPage })))
const ClinicBillingPage = lazy(() => import('@/pages/clinic/billing').then((p) => ({ default: p.ClinicBillingPage })))
const PrivacyPage = lazy(() => import('@/pages/clinic/privacy').then((p) => ({ default: p.PrivacyPage })))
const WhatsappSettingsPage = lazy(() => import('@/pages/clinic/whatsapp').then((p) => ({ default: p.WhatsappSettingsPage })))
const PatientPage = lazy(() => import('@/pages/clinic/patient').then((p) => ({ default: p.PatientPage })))
const PatientsPage = lazy(() => import('@/pages/clinic/patients').then((p) => ({ default: p.PatientsPage })))
const ClinicAnalyticsPage = lazy(() => import('@/pages/clinic/analytics').then((p) => ({ default: p.ClinicAnalyticsPage })))
const WhatsappInboxPage = lazy(() => import('@/pages/clinic/whatsapp-inbox').then((p) => ({ default: p.WhatsappInboxPage })))
const WaitingListPage = lazy(() => import('@/pages/clinic/waiting-list').then((p) => ({ default: p.WaitingListPage })))
const PatientQueuePage = lazy(() => import('@/pages/clinic/patient-queue').then((p) => ({ default: p.PatientQueuePage })))
const QueueSummaryPage = lazy(() => import('@/pages/clinic/queue-summary').then((p) => ({ default: p.QueueSummaryPage })))
const QueueSettingsPage = lazy(() => import('@/pages/clinic/queue-settings').then((p) => ({ default: p.QueueSettingsPage })))
const PatientQueueTrackerPage = lazy(() => import('@/pages/public/patient-queue-tracker').then((p) => ({ default: p.PatientQueueTrackerPage })))
const QueueTvDisplayPage = lazy(() => import('@/pages/public/queue-tv-display').then((p) => ({ default: p.QueueTvDisplayPage })))
const NoShowsPage = lazy(() => import('@/pages/clinic/no-shows').then((p) => ({ default: p.NoShowsPage })))
const DoctorSubstitutionsPage = lazy(() => import('@/pages/clinic/doctor-substitutions').then((p) => ({ default: p.DoctorSubstitutionsPage })))
const FeedbackPage = lazy(() => import('@/pages/clinic/feedback').then((p) => ({ default: p.FeedbackPage })))
const SettingsPage = lazy(() => import('@/pages/clinic/settings').then((p) => ({ default: p.SettingsPage })))
const StaffPage = lazy(() => import('@/pages/clinic/staff').then((p) => ({ default: p.StaffPage })))
const ClinicDetailPage = lazy(() => import('@/pages/platform/clinic-detail').then((p) => ({ default: p.ClinicDetailPage })))
const ClinicsPage = lazy(() => import('@/pages/platform/clinics').then((p) => ({ default: p.ClinicsPage })))
const PlatformBillingPage = lazy(() => import('@/pages/platform/billing').then((p) => ({ default: p.PlatformBillingPage })))
const BusinessOverviewPage = lazy(() => import('@/pages/platform/contracts/business-overview').then((p) => ({ default: p.BusinessOverviewPage })))
const ContractsPage = lazy(() => import('@/pages/platform/contracts/contracts-page').then((p) => ({ default: p.ContractsPage })))
const QuotationsPage = lazy(() => import('@/pages/platform/contracts/quotations-page').then((p) => ({ default: p.QuotationsPage })))
const PaymentsPage = lazy(() => import('@/pages/platform/contracts/payments-page').then((p) => ({ default: p.PaymentsPage })))
const InvoicesReceiptsPage = lazy(() => import('@/pages/platform/contracts/invoices-receipts-page').then((p) => ({ default: p.InvoicesReceiptsPage })))
const LicensesPage = lazy(() => import('@/pages/platform/contracts/licenses-page').then((p) => ({ default: p.LicensesPage })))
const RenewalsPage = lazy(() => import('@/pages/platform/contracts/renewals-reports-page').then((p) => ({ default: p.RenewalsPage })))
const RevenueReportsPage = lazy(() => import('@/pages/platform/contracts/renewals-reports-page').then((p) => ({ default: p.RevenueReportsPage })))
const ContractAuditLogsPage = lazy(() => import('@/pages/platform/contracts/renewals-reports-page').then((p) => ({ default: p.ContractAuditLogsPage })))
const ServicePricingPage = lazy(() => import('@/pages/platform/contracts/renewals-reports-page').then((p) => ({ default: p.ServicePricingPage })))
const ClinicBusinessServicePage = lazy(() => import('@/pages/clinic/business-service').then((p) => ({ default: p.ClinicBusinessServicePage })))
const PlatformOverview = lazy(() => import('@/pages/platform/overview').then((p) => ({ default: p.PlatformOverview })))
const AccountPage = lazy(() => import('@/pages/account').then((p) => ({ default: p.AccountPage })))
const ClinicChooser = lazy(() => import('@/pages/account').then((p) => ({ default: p.ClinicChooser })))
const ForgotPasswordPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.ForgotPasswordPage })))
const InvitationPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.InvitationPage })))
const ResetPasswordPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.ResetPasswordPage })))
const VerifyEmailPage = lazy(() => import('@/pages/one-time-links').then((p) => ({ default: p.VerifyEmailPage })))

/** Shows the public DocDin landing page to guests, or sends authenticated users straight to their workspace. */
function RootRoute() {
  const query = useSessionQuery()
  if (query.data) return <Navigate to={homePath(query.data)} replace />
  if (query.data === null || query.isError) return <LandingPage />
  return <div className="min-h-svh bg-background" role="status" aria-label="Loading" />
}

export function App() {
  return (
    <Suspense fallback={<div className="min-h-svh bg-background" role="status" aria-label="Loading" />}>
      <Routes>
        <Route index element={<RootRoute />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/invite" element={<InvitationPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/q/:token" element={<PatientQueueTrackerPage />} />
        <Route path="/tv/:token" element={<QueueTvDisplayPage />} />
        <Route element={<RequireSession />}>
          <Route path="/clinics" element={<ClinicChooser />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/platform" element={<PlatformShell />}>
            <Route index element={<PlatformOverview />} />
            <Route path="clinics" element={<ClinicsPage />} />
            <Route path="clinics/:id" element={<ClinicDetailPage />} />
            <Route path="billing" element={<PlatformBillingPage />} />
            <Route path="business" element={<BusinessOverviewPage />} />
            <Route path="contracts" element={<ContractsPage />} />
            <Route path="quotations" element={<QuotationsPage />} />
            <Route path="payments" element={<PaymentsPage />} />
            <Route path="invoices" element={<InvoicesReceiptsPage defaultTab="invoices" />} />
            <Route path="receipts" element={<InvoicesReceiptsPage defaultTab="receipts" />} />
            <Route path="licenses" element={<LicensesPage />} />
            <Route path="renewals" element={<RenewalsPage />} />
            <Route path="reports" element={<RevenueReportsPage />} />
            <Route path="service-pricing" element={<ServicePricingPage />} />
            <Route path="contract-audit" element={<ContractAuditLogsPage />} />
            <Route path="notifications" element={<PlatformNotificationsPage />} />
            <Route path="activity" element={<PlatformActivity />} />
          </Route>
          <Route path="/c/:clinicId" element={<ClinicShell />}>
            <Route index element={<ClinicOverview />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route element={<RequirePermission permission="appointment:read" />}>
              <Route path="appointments" element={<AppointmentsPage />} />
              <Route path="appointments/:appointmentId" element={<AppointmentPage />} />
              <Route path="analytics" element={<ClinicAnalyticsPage />} />
            </Route>
            <Route element={<RequirePermission permission="appointment:approve" />}>
              <Route path="approvals" element={<ApprovalsPage />} />
            </Route>
            <Route path="me" element={<MyDoctorPage />} />
            <Route element={<RequirePermission permission="doctor:read-all" />}>
              <Route path="doctors" element={<DoctorsPage />} />
            </Route>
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
            <Route path="notifications" element={<ClinicNotificationsPage />} />
            <Route path="settings/billing" element={<ClinicBillingPage />} />
            <Route path="settings/calendar" element={<GoogleCalendarSettingsPage />} />
            <Route element={<RequirePermission permission="clinic:update" />}>
              <Route path="settings/notifications" element={<NotificationsAdminPage />} />
              <Route path="business" element={<ClinicBusinessServicePage />} />
            </Route>
            <Route element={<RequirePermission permission="patient:manage" />}>
              <Route path="inbox" element={<WhatsappInboxPage />} />
            </Route>
            <Route element={<RequirePermission permission="appointment:read" />}>
              <Route path="queue" element={<PatientQueuePage />} />
              <Route path="queue/summary" element={<QueueSummaryPage />} />
            </Route>
            <Route path="settings/queue" element={<QueueSettingsPage />} />
            <Route element={<RequirePermission permission="appointment:manage" />}>
              <Route path="waiting-list" element={<WaitingListPage />} />
              <Route path="no-shows" element={<NoShowsPage />} />
              <Route path="substitutions" element={<DoctorSubstitutionsPage />} />
            </Route>
            <Route element={<RequirePermission permission="clinic:update" />}>
              <Route path="feedback" element={<FeedbackPage />} />
            </Route>
            <Route element={<RequirePermission permission="doctor:manage" />}>
              <Route path="integrations/google-calendar" element={<GoogleCalendarAdminPage />} />
              <Route path="integrations/whatsapp" element={<WhatsappSettingsPage />} />
            </Route>
            <Route element={<RequirePermission permission="privacy:manage" />}>
              <Route path="settings/privacy" element={<PrivacyPage />} />
            </Route>
            <Route path="profile" element={<ClinicProfilePage />} />
            <Route element={<RequirePermission permission="audit:read" />}>
              <Route path="activity" element={<ClinicActivity />} />
            </Route>
          </Route>
        </Route>
        <Route path="*" element={
          <main><ErrorPage title="This page does not exist"><Button asChild className="mt-2"><Link to="/">Go to the start page</Link></Button></ErrorPage></main>
        } />
      </Routes>
    </Suspense>
  )
}
