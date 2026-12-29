import {
  BarChart3,
  Bell,
  Building2,
  CalendarCheck2,
  CalendarDays,
  CalendarOff,
  CheckCircle2,
  Clock,
  GitBranch,
  History,
  LayoutDashboard,
  MessageSquareText,
  Palmtree,
  Settings2,
  ShieldCheck,
  Stethoscope,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'

export type IconType = ComponentType<{ className?: string }>

/**
 * Unified Lucide icon registry for navigation, settings, and module headers.
 * Single icon family with consistent 1.75 stroke weight and optical sizing.
 */
const makeIcon = (Icon: LucideIcon): IconType =>
  function ModuleIcon({ className }) {
    return <Icon aria-hidden strokeWidth={1.75} className={className} />
  }

export const HomeIcon = makeIcon(LayoutDashboard)
export const ClinicIcon = makeIcon(Building2)
export const BranchIcon = makeIcon(GitBranch)
export const DoctorIcon = makeIcon(Stethoscope)
export const StaffIcon = makeIcon(Users)
export const PatientIcon = makeIcon(UserRound)
export const CalendarIcon = makeIcon(CalendarDays)
export const AppointmentsIcon = makeIcon(CalendarCheck2)
export const ApprovalsIcon = makeIcon(CheckCircle2)
export const ScheduleIcon = makeIcon(Clock)
export const LeaveIcon = makeIcon(Palmtree)
export const HolidayIcon = makeIcon(CalendarOff)
export const HistoryIcon = makeIcon(History)
export const InboxIcon = makeIcon(MessageSquareText)
export const AnalyticsIcon = makeIcon(BarChart3)
export const SettingsIcon = makeIcon(Settings2)
export const AccountIcon = makeIcon(ShieldCheck)
export const BellIcon = makeIcon(Bell)
