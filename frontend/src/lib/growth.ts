/**
 * Clinics that existed at the end of each month, newest month last. Clinics are never deleted, so counting
 * back from the total is exact, also when `dates` holds only the newest registrations.
 */
export function growthByMonth(dates: string[], total: number, months: number, today = new Date()): { month: string; total: number }[] {
  return Array.from({ length: months }, (_, i) => {
    const next = new Date(today.getFullYear(), today.getMonth() - (months - 1 - i) + 1, 1)
    const month = new Date(next.getFullYear(), next.getMonth() - 1, 1)
    return {
      month: new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit' }).format(month),
      total: total - dates.filter((d) => new Date(d) >= next).length,
    }
  })
}
