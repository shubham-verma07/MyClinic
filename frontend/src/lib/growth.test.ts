import { expect, it } from 'vitest'
import { growthByMonth } from './growth'

it('counts clinics back from the total', () => {
  // 7 clinics, of which only the newest 3 were loaded
  const points = growthByMonth(['2027-03-10T06:00:00Z', '2027-03-02T06:00:00Z', '2027-01-20T06:00:00Z'], 7, 4, new Date(2027, 2, 15))
  expect(points.map((p) => p.total)).toEqual([4, 5, 5, 7])
})
