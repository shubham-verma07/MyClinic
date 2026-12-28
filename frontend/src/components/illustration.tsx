import reception from '@/assets/illustrations/authentication/reception-scene-animated.svg'
import clinicNetwork from '@/assets/illustrations/dashboard/clinic-network-animated.svg'
import dashboardClinic from '@/assets/illustrations/dashboard/dashboard-clinic-animated.svg'
import allClear from '@/assets/illustrations/empty-states/all-clear-animated.svg'
import dayOff from '@/assets/illustrations/empty-states/day-off-animated.svg'
import noClinics from '@/assets/illustrations/empty-states/no-clinics-animated.svg'
import noPatients from '@/assets/illustrations/empty-states/no-patients-animated.svg'
import notFound from '@/assets/illustrations/empty-states/not-found-animated.svg'
import branch from '@/assets/icons/branch.svg'
import calendar from '@/assets/icons/calendar.svg'
import clinic from '@/assets/icons/clinic.svg'
import doctor from '@/assets/icons/doctor.svg'
import patient from '@/assets/icons/patient.svg'
import staff from '@/assets/icons/staff.svg'
import { cn } from '@/lib/utils'

const ART = { reception, clinicNetwork, dashboardClinic, allClear, dayOff, noClinics, noPatients, notFound, branch, calendar, clinic, doctor, patient, staff }
export type Art = keyof typeof ART

/**
 * As <img>: each file keeps its own ids, styles, animation and reduced-motion rule. Decorative, the text beside it says
 * the same. The drawings have fixed colours made for light ground, so the dark theme puts a mint plate behind them.
 */
export const Illustration = ({ art, className }: { art: Art; className?: string }) =>
  <img src={ART[art]} alt="" width="512" height="512" className={cn('h-auto shrink-0 dark:rounded-[12%] dark:bg-mint', className)} />
