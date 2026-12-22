import { expenseFormSchema } from './schemas'

function byAmountExpense(amount: string, shares: string[]) {
  return {
    expenseDate: new Date('2026-09-01'),
    title: 'Dinner',
    amount,
    paidBy: 'a',
    splitMode: 'BY_AMOUNT',
    saveDefaultSplittingOptions: false,
    isReimbursement: false,
    paidFor: shares.map((shares, i) => ({ participant: `p${i}`, shares })),
  }
}

function issueMessages(input: unknown): string[] {
  const result = expenseFormSchema.safeParse(input)
  return result.success ? [] : result.error.issues.map((i) => i.message)
}

describe('expenseFormSchema, split by amount', () => {
  it('accepts amounts that add up to the expense amount', () => {
    expect(
      issueMessages(
        byAmountExpense('524.34', [
          '110.11',
          '209.74',
          '104.87',
          '89.14',
          '10.48',
        ]),
      ),
    ).toEqual([])
  })

  it('rejects amounts one cent off', () => {
    expect(
      issueMessages(
        byAmountExpense('524.34', [
          '110.11',
          '209.74',
          '104.87',
          '89.14',
          '10.49',
        ]),
      ),
    ).toEqual(['amountSum'])
  })

  it('sums amounts typed with a decimal comma', () => {
    expect(
      issueMessages(byAmountExpense('100', ['50', '30', '20,00'])),
    ).toEqual([])
  })

  it('reports an emptied amount instead of throwing on it', () => {
    expect(issueMessages(byAmountExpense('100', ['60', '']))).toEqual([
      'noZeroShares',
      'amountSum',
    ])
  })
})

describe('expenseFormSchema, recurrence', () => {
  const monthly = (extra: object) => ({
    ...byAmountExpense('10', ['10']),
    recurrenceRule: 'MONTHLY',
    ...extra,
  })

  it('defaults to every 1 unit without an end date', () => {
    const result = expenseFormSchema.parse(monthly({ recurrenceEndDate: '' }))
    expect(result.recurrenceInterval).toBe(1)
    expect(result.recurrenceEndDate).toBeUndefined()
  })

  it('accepts an interval typed in the form', () => {
    expect(
      expenseFormSchema.parse(monthly({ recurrenceInterval: '6' }))
        .recurrenceInterval,
    ).toBe(6)
  })

  it('rejects an interval below 1', () => {
    expect(issueMessages(monthly({ recurrenceInterval: 0 }))).not.toEqual([])
  })

  it('rejects an end date before the expense date', () => {
    expect(issueMessages(monthly({ recurrenceEndDate: '2026-08-31' }))).toEqual(
      ['recurrenceEndBeforeStart'],
    )
    expect(issueMessages(monthly({ recurrenceEndDate: '2026-09-01' }))).toEqual(
      [],
    )
  })
})
