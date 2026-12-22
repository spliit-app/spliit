import { nextRecurringDate, usesAnchorDay } from './recurrence'

describe('nextRecurringDate', () => {
  it('keeps the monthly anchor day after a short month', () => {
    const january = new Date(Date.UTC(2025, 0, 31))
    const february = nextRecurringDate('MONTHLY', january, 31)
    expect(february.toISOString().slice(0, 10)).toBe('2025-02-28')
    const march = nextRecurringDate('MONTHLY', february, 31)
    expect(march.toISOString().slice(0, 10)).toBe('2025-03-31')
  })

  it('steps daily and weekly without an anchor', () => {
    const start = new Date(Date.UTC(2025, 0, 31))
    expect(nextRecurringDate('DAILY', start).toISOString().slice(0, 10)).toBe(
      '2025-02-01',
    )
    expect(nextRecurringDate('WEEKLY', start).toISOString().slice(0, 10)).toBe(
      '2025-02-07',
    )
  })
})

describe('nextRecurringDate yearly', () => {
  const day = (date: Date) => date.toISOString().slice(0, 10)

  it('repeats on the same day one year later', () => {
    const start = new Date(Date.UTC(2025, 2, 15))
    expect(day(nextRecurringDate('YEARLY', start, 15))).toBe('2026-03-15')
  })

  it('returns to 29 February in the next leap year', () => {
    let date = new Date(Date.UTC(2024, 1, 29))
    const dates = []
    for (let i = 0; i < 4; i++) {
      date = nextRecurringDate('YEARLY', date, 29)
      dates.push(day(date))
    }
    expect(dates).toEqual([
      '2025-02-28',
      '2026-02-28',
      '2027-02-28',
      '2028-02-29',
    ])
  })

  it('falls back to the day of the prior date without an anchor', () => {
    const start = new Date(Date.UTC(2025, 11, 31))
    expect(day(nextRecurringDate('YEARLY', start))).toBe('2026-12-31')
  })
})

describe('usesAnchorDay', () => {
  it('is true only for monthly and yearly', () => {
    expect(usesAnchorDay('MONTHLY')).toBe(true)
    expect(usesAnchorDay('YEARLY')).toBe(true)
    expect(usesAnchorDay('DAILY')).toBe(false)
    expect(usesAnchorDay('WEEKLY')).toBe(false)
    expect(usesAnchorDay('NONE')).toBe(false)
    expect(usesAnchorDay(null)).toBe(false)
  })
})

describe('nextRecurringDate edge cases', () => {
  const day = (date: Date) => date.toISOString().slice(0, 10)

  it('lands on February 29th in a leap year', () => {
    const january = new Date(Date.UTC(2024, 0, 31))
    expect(day(nextRecurringDate('MONTHLY', january, 31))).toBe('2024-02-29')
  })

  it('clamps a 29th or 30th anchor to the end of February', () => {
    const january = new Date(Date.UTC(2025, 0, 30))
    expect(day(nextRecurringDate('MONTHLY', january, 30))).toBe('2025-02-28')
    expect(day(nextRecurringDate('MONTHLY', january, 29))).toBe('2025-02-28')
  })

  it('rolls from December into January of the next year', () => {
    const december = new Date(Date.UTC(2025, 11, 31))
    expect(day(nextRecurringDate('MONTHLY', december, 31))).toBe('2026-01-31')
  })

  it('falls back to the day of the prior date without an anchor', () => {
    const february = new Date(Date.UTC(2025, 1, 28))
    expect(day(nextRecurringDate('MONTHLY', february))).toBe('2025-03-28')
    expect(day(nextRecurringDate('MONTHLY', february, null))).toBe('2025-03-28')
  })

  it('keeps the time of day of the prior date', () => {
    const prior = new Date(Date.UTC(2025, 0, 31, 13, 45))
    expect(nextRecurringDate('MONTHLY', prior, 31).toISOString()).toBe(
      '2025-02-28T13:45:00.000Z',
    )
  })

  it('returns the prior date unchanged for NONE', () => {
    const prior = new Date(Date.UTC(2025, 0, 31))
    const next = nextRecurringDate('NONE', prior)
    expect(next.getTime()).toBe(prior.getTime())
    expect(next).not.toBe(prior)
  })

  it('throws on an unknown rule', () => {
    const prior = new Date(Date.UTC(2025, 0, 31))
    expect(() => nextRecurringDate('HOURLY' as never, prior)).toThrow(
      'Unknown recurrence rule: HOURLY',
    )
  })
})

describe('nextRecurringDate with an interval', () => {
  const day = (date: Date) => date.toISOString().slice(0, 10)

  it('repeats every six months and keeps the anchor day', () => {
    let date = new Date(Date.UTC(2025, 7, 31))
    const dates = []
    for (let i = 0; i < 3; i++) {
      date = nextRecurringDate('MONTHLY', date, 31, 6)
      dates.push(day(date))
    }
    expect(dates).toEqual(['2026-02-28', '2026-08-31', '2027-02-28'])
  })

  it('repeats every two weeks and every three days', () => {
    const start = new Date(Date.UTC(2025, 0, 31))
    expect(day(nextRecurringDate('WEEKLY', start, null, 2))).toBe('2025-02-14')
    expect(day(nextRecurringDate('DAILY', start, null, 3))).toBe('2025-02-03')
  })

  it('repeats every two years from 29 February', () => {
    const start = new Date(Date.UTC(2024, 1, 29))
    expect(day(nextRecurringDate('YEARLY', start, 29, 2))).toBe('2026-02-28')
    expect(day(nextRecurringDate('YEARLY', start, 29, 4))).toBe('2028-02-29')
  })
})
