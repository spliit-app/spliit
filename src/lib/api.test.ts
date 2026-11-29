import type { Prisma } from '@/generated/prisma/client'
import { getGroupExpenses, updateExpense } from './api'
import { ExpenseFormValues } from './schemas'

const mockDatabase = {
  $queryRaw: jest.fn(),
  $transaction: jest.fn<
    Promise<unknown>,
    [(transaction: object) => Promise<unknown>]
  >(),
  activity: { create: jest.fn() },
  expense: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn<
      Promise<void>,
      [{ data: Prisma.ExpenseUncheckedUpdateInput }]
    >(),
  },
  group: { findUnique: jest.fn() },
  recurringExpenseLink: { findMany: jest.fn() },
}

jest.mock('./prisma', () => ({
  get prisma() {
    return mockDatabase
  },
}))

let mockIdCount = 0
jest.mock('./random', () => ({
  randomId: () => `random-id-${++mockIdCount}`,
}))

const activeParticipant = { id: 'participant-1', leftAt: null }

describe('getGroupExpenses', () => {
  it('copies the documents of a recurring expense to the next occurrence instead of moving them', async () => {
    const document = {
      id: 'document-1',
      url: 'https://example.com/receipt.jpg',
      width: 800,
      height: 600,
      expenseId: 'expense-1',
    }
    const currentFrameExpense = {
      id: 'expense-1',
      groupId: 'group-1',
      title: 'Rent',
      amount: 1000,
      splitMode: 'EVENLY',
      categoryId: 0,
      paidById: 'participant-1',
      recurrenceRule: 'DAILY',
      createdAt: new Date(),
      category: null,
      paidBy: { id: 'participant-1' },
      paidFor: [
        { expenseId: 'expense-1', participantId: 'participant-1', shares: 1 },
      ],
      documents: [document],
    }

    const createExpense = jest.fn(async ({ data }) => ({
      ...currentFrameExpense,
      id: data.id,
      createdAt: new Date(),
    }))
    const transaction = {
      $queryRaw: jest.fn(),
      group: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ participants: [activeParticipant] }),
      },
      expense: { create: createExpense },
      recurringExpenseLink: {
        update: jest.fn(),
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            nextExpenseDate: new Date(Date.now() - 60 * 60 * 1000),
            currentFrameExpense,
          })
          .mockResolvedValue(null),
      },
    }

    mockDatabase.recurringExpenseLink.findMany.mockResolvedValue([
      {
        id: 'link-1',
        groupId: 'group-1',
        currentFrameExpenseId: 'expense-1',
        // An hour ago, so exactly one daily occurrence is due.
        nextExpenseDate: new Date(Date.now() - 60 * 60 * 1000),
        nextExpenseCreatedAt: null,
        currentFrameExpense,
      },
    ])
    mockDatabase.$transaction.mockImplementation((callback) =>
      callback(transaction),
    )
    mockDatabase.expense.findMany.mockResolvedValue([])

    await getGroupExpenses('group-1')

    expect(createExpense).toHaveBeenCalledTimes(1)
    const { documents } = createExpense.mock.calls[0][0].data
    expect(documents).toEqual({
      createMany: {
        data: [
          {
            id: expect.any(String),
            url: document.url,
            width: document.width,
            height: document.height,
          },
        ],
      },
    })
    // Reusing the id would point the existing document at the new expense
    // and take it away from the expense it was uploaded for.
    expect(documents.createMany.data[0].id).not.toBe(document.id)
  })

  it('returns saved expenses when one recurring write fails and tries the other due links', async () => {
    const failure = new Error('Transaction timed out')
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    const saved = [{ id: 'saved-expense' }]
    mockDatabase.recurringExpenseLink.findMany.mockResolvedValue([
      { id: 'locked' },
      { id: 'other' },
    ])
    mockDatabase.expense.findMany.mockResolvedValue(saved)
    mockDatabase.$transaction.mockClear()
    mockDatabase.$transaction
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(null)

    try {
      await expect(getGroupExpenses('group-1')).resolves.toEqual(saved)
      expect(mockDatabase.$transaction).toHaveBeenCalledTimes(2)
    } finally {
      log.mockRestore()
    }
  })
})

describe('createRecurringExpenses', () => {
  const day = (date: Date) => date.toISOString().slice(0, 10)

  function setUp({
    recurrenceRule,
    expenseDate,
    nextExpenseDate,
    anchorDay,
    splitMode = 'EVENLY',
    paidById = 'participant-1',
    participantLeftAt = null,
  }: {
    recurrenceRule: string | null
    expenseDate: Date
    nextExpenseDate: Date
    anchorDay: number | null
    splitMode?: string
    paidById?: string
    participantLeftAt?: Date | null
  }) {
    const currentFrameExpense = {
      id: 'expense-1',
      groupId: 'group-1',
      title: 'Rent',
      amount: 1000,
      splitMode,
      categoryId: 0,
      paidById,
      recurrenceRule,
      expenseDate,
      createdAt: new Date(),
      category: null,
      paidBy: { id: 'participant-1' },
      paidFor: [
        { participantId: activeParticipant.id, shares: 100 },
        { participantId: 'participant-2', shares: 200 },
      ],
      documents: [],
    }
    let openLink = {
      nextExpenseDate,
      anchorDay,
      currentFrameExpense,
    }
    const createExpense = jest.fn(async ({ data }) => {
      openLink = {
        ...data.recurringExpenseLink.create,
        currentFrameExpense: {
          ...currentFrameExpense,
          expenseDate: data.expenseDate,
          paidFor: data.paidFor.createMany.data,
        },
      }
      return { createdAt: new Date() }
    })
    const updateLink = jest.fn()
    const transaction = {
      $queryRaw: jest.fn(),
      group: {
        findUnique: jest.fn().mockResolvedValue({
          participants: [
            activeParticipant,
            { id: 'participant-2', leftAt: participantLeftAt },
          ],
        }),
      },
      expense: { create: createExpense },
      recurringExpenseLink: {
        update: updateLink,
        findUnique: jest.fn(({ where }) =>
          openLink.nextExpenseDate <= where.nextExpenseDate.lte
            ? openLink
            : null,
        ),
      },
    }
    mockDatabase.recurringExpenseLink.findMany.mockResolvedValue([
      { id: 'link-1' },
    ])
    mockDatabase.$transaction.mockImplementation((callback) =>
      callback(transaction),
    )
    mockDatabase.expense.findMany.mockResolvedValue([])
    return { createExpense, updateLink }
  }

  beforeEach(() => jest.clearAllMocks())

  it.each([null, 'NONE'])(
    'creates nothing and returns when the rule is %p',
    async (recurrenceRule) => {
      const { createExpense } = setUp({
        recurrenceRule,
        expenseDate: new Date(Date.UTC(2025, 0, 31)),
        nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
        anchorDay: null,
      })

      await getGroupExpenses('group-1')

      expect(createExpense).not.toHaveBeenCalled()
    },
  )

  it('keeps the stored anchor day across a short month', async () => {
    const { createExpense } = setUp({
      recurrenceRule: 'MONTHLY',
      expenseDate: new Date(Date.UTC(2025, 0, 31)),
      nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
      anchorDay: 31,
    })

    await getGroupExpenses('group-1')

    const created = createExpense.mock.calls.map(([{ data }]) => data)
    expect(day(created[0].expenseDate)).toBe('2025-02-28')
    expect(day(created[1].expenseDate)).toBe('2025-03-31')
    expect(created[0].recurringExpenseLink.create.anchorDay).toBe(31)
  })

  it('derives the anchor day of a link created before the column existed', async () => {
    const { createExpense, updateLink } = setUp({
      recurrenceRule: 'MONTHLY',
      expenseDate: new Date(Date.UTC(2025, 0, 31)),
      nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
      anchorDay: null,
    })

    await getGroupExpenses('group-1')

    const created = createExpense.mock.calls.map(([{ data }]) => data)
    expect(day(created[1].expenseDate)).toBe('2025-03-31')
    expect(created[0].recurringExpenseLink.create.anchorDay).toBe(31)
    expect(updateLink.mock.calls[0][0].data.anchorDay).toBe(31)
  })

  it('repeats a yearly expense on 29 February in common years', async () => {
    const { createExpense } = setUp({
      recurrenceRule: 'YEARLY',
      expenseDate: new Date(Date.UTC(2024, 1, 29)),
      nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
      anchorDay: null,
    })

    await getGroupExpenses('group-1')

    const created = createExpense.mock.calls.map(([{ data }]) => data)
    expect(day(created[0].expenseDate)).toBe('2025-02-28')
    expect(day(created[1].expenseDate)).toBe('2026-02-28')
    expect(created[0].recurringExpenseLink.create.anchorDay).toBe(29)
  })
  it.each(['EVENLY', 'BY_SHARES'])(
    'applies %s to the occurrence date',
    async (splitMode) => {
      const { createExpense } = setUp({
        recurrenceRule: 'MONTHLY',
        expenseDate: new Date('2025-01-01'),
        nextExpenseDate: new Date('2025-02-01'),
        anchorDay: 1,
        splitMode,
        participantLeftAt: new Date('2025-02-03'),
      })

      await getGroupExpenses('group-1')

      const [before, after] = createExpense.mock.calls.map(
        ([{ data }]) => data.paidFor.createMany.data,
      )
      expect(before).toEqual([
        { participantId: 'participant-1', shares: 100 },
        { participantId: 'participant-2', shares: 200 },
      ])
      expect(after).toEqual([{ participantId: 'participant-1', shares: 100 }])
    },
  )

  it.each([
    ['BY_AMOUNT', 'participant-1'],
    ['BY_PERCENTAGE', 'participant-1'],
    ['EVENLY', 'participant-2'],
  ])(
    'stops %s when its payer or a fixed share belongs to a former participant',
    async (splitMode, paidById) => {
      const { createExpense, updateLink } = setUp({
        recurrenceRule: 'MONTHLY',
        expenseDate: new Date('2025-01-01'),
        nextExpenseDate: new Date('2025-02-01'),
        anchorDay: 1,
        splitMode,
        paidById,
        participantLeftAt: new Date('2025-01-03'),
      })

      await getGroupExpenses('group-1')

      expect(createExpense).not.toHaveBeenCalled()
      expect(updateLink).toHaveBeenCalledWith({
        where: { id: 'link-1' },
        data: { stoppedAt: expect.any(Date) },
      })
    },
  )
})

describe('updateExpense', () => {
  const existingExpense = {
    id: 'expense-1',
    groupId: 'group-1',
    title: 'Rent',
    expenseDate: new Date(Date.UTC(2025, 0, 15)),
    recurrenceRule: 'MONTHLY',
    paidFor: [{ expenseId: 'expense-1', participantId: 'participant-1' }],
    documents: [],
    recurringExpenseLink: {
      id: 'link-1',
      nextExpenseCreatedAt: null,
      stoppedAt: null,
      nextExpenseDate: new Date(Date.UTC(2025, 1, 15)),
      anchorDay: 15,
    },
  }

  const formValues = (
    overrides: Partial<ExpenseFormValues>,
  ): ExpenseFormValues => ({
    expenseDate: existingExpense.expenseDate,
    saveDefaultSplittingOptions: false,
    title: 'Rent',
    category: 0,
    amount: 1000,
    paidBy: 'participant-1',
    paidFor: [{ participant: 'participant-1', shares: 1 }],
    splitMode: 'EVENLY',
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'MONTHLY',
    ...overrides,
  })

  async function linkUpdate(values: ExpenseFormValues) {
    mockDatabase.$transaction.mockImplementation((callback) =>
      callback(mockDatabase),
    )
    mockDatabase.group.findUnique.mockResolvedValue({
      id: 'group-1',
      participants: [{ id: 'participant-1' }],
    })
    mockDatabase.expense.findUnique.mockResolvedValue(existingExpense)
    await updateExpense('group-1', 'expense-1', values)
    return mockDatabase.expense.update.mock.calls[0][0].data
      .recurringExpenseLink
  }

  beforeEach(() => jest.clearAllMocks())

  it('reschedules the next occurrence from the new expense date', async () => {
    const link = await linkUpdate(
      formValues({ expenseDate: new Date(Date.UTC(2025, 0, 31)) }),
    )

    expect(link).toEqual({
      update: {
        nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
        anchorDay: 31,
      },
      delete: false,
    })
  })

  it('leaves the link alone when neither the date nor the rule changes', async () => {
    const link = await linkUpdate(formValues({ title: 'New rent' }))

    expect(link).toEqual({ delete: false })
  })

  it('only deletes the link when the rule is switched to NONE', async () => {
    const link = await linkUpdate(
      formValues({
        recurrenceRule: 'NONE',
        expenseDate: new Date(Date.UTC(2025, 0, 31)),
      }),
    )

    expect(link).toEqual({ delete: true })
  })

  it('schedules the next occurrence a year later when switching to yearly', async () => {
    const link = await linkUpdate(formValues({ recurrenceRule: 'YEARLY' }))

    expect(link?.update).toEqual({
      nextExpenseDate: new Date(Date.UTC(2026, 0, 15)),
      anchorDay: 15,
    })
  })

  it('clears the anchor day when switching to weekly', async () => {
    const link = await linkUpdate(formValues({ recurrenceRule: 'WEEKLY' }))

    expect(link?.update).toEqual({
      nextExpenseDate: new Date(Date.UTC(2025, 0, 22)),
      anchorDay: null,
    })
  })
})
