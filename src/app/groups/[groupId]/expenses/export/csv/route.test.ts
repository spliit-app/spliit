/**
 * @jest-environment node
 */
import { prisma } from '../../../../../../lib/prisma'
import { GET } from './route'

jest.mock('../../../../../../lib/prisma', () => ({
  prisma: { group: { findUnique: jest.fn() } },
}))
jest.mock('content-disposition', () => ({ create: () => 'attachment' }))

async function exportCsv(group: {
  currency: string
  currencyCode: string | null
}) {
  jest.mocked(prisma.group.findUnique).mockResolvedValue({
    id: 'group-1',
    name: 'Trip',
    ...group,
    participants: [{ id: 'participant-1', name: 'Alice' }],
    expenses: [
      {
        id: 'expense-1',
        expenseDate: new Date(Date.UTC(2025, 0, 6)),
        title: 'Dinner',
        category: { name: 'General' },
        amount: 1000,
        originalAmount: null,
        originalCurrency: null,
        conversionRate: null,
        paidById: 'participant-1',
        paidFor: [{ participantId: 'participant-1', shares: 1 }],
        isReimbursement: false,
        splitMode: 'EVENLY',
      },
    ],
  } as never)

  const response = await GET(new Request('http://localhost'), {
    params: Promise.resolve({ groupId: 'group-1' }),
  })
  return (await response.text()).split('\n')
}

describe('CSV export', () => {
  it('fills the currency column with the currency code', async () => {
    const [, row] = await exportCsv({ currency: '$', currencyCode: 'USD' })

    expect(row).toBe(
      '"2025-01-06","Dinner","General","USD","10.00",,,,"No","Evenly",10',
    )
  })

  it.each([null, ''])(
    'fills the currency column with the symbol of a custom currency (code %p)',
    async (currencyCode) => {
      const [, row] = await exportCsv({ currency: 'pts', currencyCode })

      expect(row).toBe(
        '"2025-01-06","Dinner","General","pts","10.00",,,,"No","Evenly",10',
      )
    },
  )
})
