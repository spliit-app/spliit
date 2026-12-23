import { expenseFormSchema } from './schemas'

function byAmountExpense(amount: string | number, shares: (string | number)[]) {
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

describe('expenseFormSchema, income', () => {
  it('accepts negative amounts that add up to the income', () => {
    expect(issueMessages(byAmountExpense('-100', ['-60', '-40']))).toEqual([])
  })

  it('accepts them in minor units, as the API receives them', () => {
    expect(issueMessages(byAmountExpense(-10000, [-6000, -4000]))).toEqual([])
  })

  it('rejects amounts that are not negative', () => {
    expect(issueMessages(byAmountExpense('-100', ['-150', '50']))).toEqual([
      'incomeAmountsNegative',
    ])
    expect(issueMessages(byAmountExpense('-100', ['-100', '0']))).toEqual([
      'incomeAmountsNegative',
    ])
  })

  it('still takes positive shares and percentages', () => {
    expect(
      issueMessages({
        ...byAmountExpense('-100', ['1', '3']),
        splitMode: 'BY_SHARES',
      }),
    ).toEqual([])
    expect(
      issueMessages({
        ...byAmountExpense('-100', ['-1', '3']),
        splitMode: 'BY_SHARES',
      }),
    ).toEqual(['noZeroShares'])
    expect(
      issueMessages({
        ...byAmountExpense('-100', ['25', '75']),
        splitMode: 'BY_PERCENTAGE',
      }),
    ).toEqual([])
  })

  it('ignores amounts left over from another mode in an even split', () => {
    expect(
      issueMessages({
        ...byAmountExpense('-100', ['-50.00', '-50.00']),
        splitMode: 'EVENLY',
      }),
    ).toEqual([])
  })
})

describe('expenseFormSchema, expense', () => {
  it('rejects a negative amount in a split by amount', () => {
    expect(issueMessages(byAmountExpense('100', ['150', '-50']))).toEqual([
      'noZeroShares',
    ])
  })
})
