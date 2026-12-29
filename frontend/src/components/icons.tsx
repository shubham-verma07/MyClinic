import type { ComponentType, ReactNode } from 'react'

export type IconType = ComponentType<{ className?: string }>

/**
 * The module icons: the shapes of src/assets/icons, redrawn on a 24 px grid because their lines vanish at menu size.
 * Lines take the text colour. `fill` and `accent` are theme tokens. Decorative: a label always stands beside them.
 */
const icon = (drawing: ReactNode): IconType => function Icon({ className }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{drawing}</svg>
  )
}
const fill = 'var(--icon-fill)'
const accent = 'var(--icon-accent)'

export const HomeIcon = icon(<><rect x="3.5" y="3.5" width="7" height="9" rx="2" fill={fill} /><rect x="13.5" y="3.5" width="7" height="5" rx="2" /><rect x="13.5" y="11.5" width="7" height="9" rx="2" fill={fill} /><path d="M4.5 18h5" stroke={accent} strokeWidth="2" /></>)
export const ClinicIcon = icon(<><path d="M4 20.5V9.5L12 3.8l8 5.7v11Z" fill={fill} /><path d="M9.8 20.5v-4.2h4.4v4.2" /><path d="M12 8.6v4M10 10.6h4" stroke={accent} strokeWidth="2" /></>)
export const BranchIcon = icon(<><path d="M10 10 6.6 7.2M14 10l3.4-2.8M12 15v2" /><circle cx="12" cy="12" r="3" fill={accent} stroke="none" /><circle cx="5" cy="5.8" r="2.2" fill={fill} /><circle cx="19" cy="5.8" r="2.2" fill={fill} /><circle cx="12" cy="19.2" r="2.2" fill={fill} /></>)
export const DoctorIcon = icon(<><circle cx="12" cy="7.6" r="3.9" fill={fill} /><path d="M4.5 20.5c.6-4.6 3.2-6.8 7.5-6.8s6.9 2.2 7.5 6.8Z" fill={fill} /><path d="m9.8 14.4 2.2 2.4 2.2-2.4" stroke={accent} strokeWidth="2" /></>)
export const StaffIcon = icon(<><path d="M15.6 5.2a3 3 0 0 1 .4 5.9M17 14c2.5.5 4 2.5 4.2 5.5" /><circle cx="9" cy="8" r="3.6" fill={fill} /><path d="M2.5 19.800c.5-4.2 2.7-6.2 6.5-6.200s6 2 6.5 6.200Z" fill={fill} /><path d="M10 17h2.6" stroke={accent} strokeWidth="2" /></>)
export const PatientIcon = icon(<><circle cx="12" cy="7.4" r="3.7" fill={fill} /><path d="M4.5 20.500c.5-4.7 3.1-7 7.5-7s7 2.3 7.5 7Z" fill={fill} /><path d="M7.8 17.600h2l1-1.8 1.5 3.2 1-1.400h2.8" stroke={accent} /></>)
export const CalendarIcon = icon(<><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill={fill} /><path d="M3.5 9.800h17M8 3v3.500M16 3v3.5" /><path d="M12 12.500v5M9.5 15h5" stroke={accent} strokeWidth="2" /></>)
export const AppointmentsIcon = icon(<><rect x="4" y="4.5" width="16" height="16" rx="2.5" fill={fill} /><path d="M4 9.5h16M8.5 3v3M15.5 3v3" /><path d="M8.5 14h7M8.5 17.5h4.5" stroke={accent} strokeWidth="2" /></>)
export const ApprovalsIcon = icon(<><circle cx="12" cy="12" r="8.5" fill={fill} /><path d="m8.8 12.2 2.2 2.2 4.4-4.6" stroke={accent} strokeWidth="2" /></>)
export const ScheduleIcon = icon(<><circle cx="12" cy="12" r="8.5" fill={fill} /><path d="M12 7v5l3.5 2" stroke={accent} strokeWidth="2" /></>)
export const LeaveIcon = icon(<><path d="M7.2 16a4.8 4.8 0 0 1 9.6 0Z" fill={fill} /><path d="M3 16h18M6 20h12" /><path d="M12 5v2.500M5.3 8.300l1.7 1.600M18.7 8.3 17 9.9" stroke={accent} strokeWidth="2" /></>)
export const HolidayIcon = icon(<><path d="M5.5 21V3.5" /><path d="M5.5 4.500h13l-3 4 3 4h-13Z" fill={fill} /><path d="M9 8.500h3" stroke={accent} strokeWidth="2" /></>)
export const HistoryIcon = icon(<><rect x="4.5" y="3.5" width="15" height="17" rx="2.5" fill={fill} /><path d="M11.5 8h4.500M11.5 12h4.500M11.5 16h4.5" /><path d="M8 8v0M8 12v0M8 16v0" stroke={accent} strokeWidth="2.4" /></>)
export const SettingsIcon = icon(<><path d="M4 7h16M4 12h16M4 17h16" /><circle cx="9" cy="7" r="2.2" fill={fill} /><circle cx="15.5" cy="12" r="2.2" fill={accent} stroke="none" /><circle cx="8" cy="17" r="2.2" fill={fill} /></>)
export const AccountIcon = icon(<><path d="M12 3.2 19.5 6v5.500c0 4.5-3 7.7-7.5 9.3-4.5-1.6-7.5-4.8-7.5-9.300V6Z" fill={fill} /><path d="m9 12 2.2 2.200L15.3 10" stroke={accent} strokeWidth="2" /></>)
export const BellIcon = icon(<><path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.5 1.500h-15Z" fill={fill} /><path d="M10 20.500h4" stroke={accent} strokeWidth="2" /></>)
