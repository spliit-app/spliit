import { SplitMode } from '@/generated/prisma/browser'
import {
  distributeAmount,
  getExpenseShares,
  getParticipantShare,
  ShareInput,
} from './shares'

const SPLIT_MODES: SplitMode[] = [
  'EVENLY',
  'BY_SHARES',
  'BY_PERCENTAGE',
  'BY_AMOUNT',
]

function expense(
  id: string,
  amount: number,
  paidFor: [string, number][],
  splitMode: SplitMode = 'EVENLY',
): ShareInput {
  return {
    id,
    amount,
    splitMode,
    paidFor: paidFor.map(([participantId, shares]) => ({
      participantId,
      shares,
    })),
  }
}

function sum(shares: Map<string, number>) {
  return Array.from(shares.values()).reduce((total, share) => total + share, 0)
}

/** The shares themselves, smallest first — who gets which is a separate test. */
function sorted(shares: Map<string, number>) {
  return Array.from(shares.values()).sort((a, b) => a - b)
}

describe('getExpenseShares', () => {
  it.each(SPLIT_MODES)(
    'splits the whole amount and nothing more (%s)',
    (splitMode) => {
      const shares = getExpenseShares(
        expense(
          'e1',
          9500,
          [
            ['alice', 1],
            ['bob', 1],
            ['carol', 1],
          ],
          splitMode,
        ),
      )

      expect(sum(shares)).toBe(9500)
      expect(Array.from(shares.values()).every(Number.isInteger)).toBe(true)
    },
  )

  it('does not leave a stranded minor unit on an even split', () => {
    const shares = getExpenseShares(
      expense('e1', 9500, [
        ['alice', 1],
        ['bob', 1],
        ['carol', 1],
      ]),
    )

    expect(sorted(shares)).toEqual([3166, 3167, 3167])
  })

  it('ignores the stored shares in EVENLY mode', () => {
    const shares = getExpenseShares(
      expense('e1', 100, [
        ['alice', 7],
        ['bob', 1],
      ]),
    )

    expect(shares.get('alice')).toBe(50)
    expect(shares.get('bob')).toBe(50)
  })

  it('splits BY_SHARES proportionally', () => {
    const shares = getExpenseShares(
      expense(
        'e1',
        100,
        [
          ['alice', 1],
          ['bob', 2],
        ],
        'BY_SHARES',
      ),
    )

    expect(shares.get('alice')).toBe(33)
    expect(shares.get('bob')).toBe(67)
  })

  it('leaves exact BY_AMOUNT shares untouched', () => {
    const shares = getExpenseShares(
      expense(
        'e1',
        1000,
        [
          ['alice', 333],
          ['bob', 333],
          ['carol', 334],
        ],
        'BY_AMOUNT',
      ),
    )

    expect(shares.get('alice')).toBe(333)
    expect(shares.get('bob')).toBe(333)
    expect(shares.get('carol')).toBe(334)
  })

  it('normalises BY_PERCENTAGE shares that do not add up to 100%', () => {
    // A row that predates the schema refinement, or came in through the import
    // script: 60/20 of a 100 expense. Taken literally that splits 80 and leaks
    // the rest; as a ratio it splits the whole amount 75/25.
    const shares = getExpenseShares(
      expense(
        'e1',
        100,
        [
          ['alice', 6000],
          ['bob', 2000],
        ],
        'BY_PERCENTAGE',
      ),
    )

    expect(shares.get('alice')).toBe(75)
    expect(shares.get('bob')).toBe(25)
    expect(sum(shares)).toBe(100)
  })

  it('normalises BY_AMOUNT shares that do not add up to the amount', () => {
    const shares = getExpenseShares(
      expense(
        'e1',
        100,
        [
          ['alice', 30],
          ['bob', 30],
        ],
        'BY_AMOUNT',
      ),
    )

    expect(sum(shares)).toBe(100)
  })

  it('splits an income (negative amount) without losing a minor unit', () => {
    const shares = getExpenseShares(
      expense('e1', -9500, [
        ['alice', 1],
        ['bob', 1],
        ['carol', 1],
      ]),
    )

    expect(sum(shares)).toBe(-9500)
    expect(sorted(shares)).toEqual([-3167, -3167, -3166])
  })

  it('gives everyone nothing when the shares add up to zero', () => {
    const shares = getExpenseShares(
      expense(
        'e1',
        100,
        [
          ['alice', 0],
          ['bob', 0],
        ],
        'BY_SHARES',
      ),
    )

    expect(shares.get('alice')).toBe(0)
    expect(shares.get('bob')).toBe(0)
  })

  it('handles an expense nobody was paid for', () => {
    expect(getExpenseShares(expense('e1', 100, [])).size).toBe(0)
  })

  it('does not depend on the order the participants come back from the database', () => {
    const paidFor: [string, number][] = [
      ['alice', 1],
      ['bob', 1],
      ['carol', 1],
    ]

    expect(
      getExpenseShares(expense('e1', 100, [...paidFor].reverse())),
    ).toEqual(getExpenseShares(expense('e1', 100, paidFor)))
  })

  it('gives the same expense the same split every time', () => {
    const split = () =>
      getExpenseShares(
        expense('e1', 100, [
          ['alice', 1],
          ['bob', 1],
          ['carol', 1],
        ]),
      )

    expect(split()).toEqual(split())
  })

  it('does not always offer the leftover minor unit to the same participant', () => {
    const participants = ['alice', 'bob', 'carol']
    const receivers = new Set<string>()

    for (let index = 0; index < 50; index++) {
      const shares = getExpenseShares(
        expense(
          `expense-${index}`,
          100,
          participants.map((id): [string, number] => [id, 1]),
        ),
      )
      for (const id of participants) {
        if (shares.get(id) === 34) receivers.add(id)
      }
    }

    expect(receivers).toEqual(new Set(participants))
  })

  it('starts at the first participant for an expense without an id', () => {
    const shares = getExpenseShares({
      amount: 100,
      splitMode: 'EVENLY',
      paidFor: [
        { participantId: 'bob', shares: 1 },
        { participantId: 'alice', shares: 1 },
        { participantId: 'carol', shares: 1 },
      ],
    })

    expect(shares.get('alice')).toBe(34)
    expect(sum(shares)).toBe(100)
  })
})

describe('getParticipantShare', () => {
  const evenly = expense('e1', 100, [
    ['alice', 1],
    ['bob', 1],
  ])

  it('returns the participant’s share', () => {
    expect(getParticipantShare('alice', evenly)).toBe(50)
  })

  it('returns zero for someone the expense was not paid for', () => {
    expect(getParticipantShare('carol', evenly)).toBe(0)
  })

  it('returns zero when there is no active participant', () => {
    expect(getParticipantShare(null, evenly)).toBe(0)
  })
})

describe('distributeAmount', () => {
  it('adds up to the amount when it does not divide evenly', () => {
    expect(distributeAmount(9500, 3)).toEqual([3167, 3167, 3166])
  })

  it('divides an even amount evenly', () => {
    expect(distributeAmount(900, 3)).toEqual([300, 300, 300])
  })

  it('adds up for a negative amount', () => {
    expect(distributeAmount(-9500, 3)).toEqual([-3166, -3167, -3167])
  })

  it('has nothing to distribute over nobody', () => {
    expect(distributeAmount(100, 0)).toEqual([])
  })
})

describe('getExpenseShares, prorated by active days', () => {
  const d = (iso: string) => new Date(`${iso}T00:00:00Z`)
  // A 30-day billing period: 1 to 30 April, the next frame on 1 May.
  const april = { start: d('2026-04-01'), end: d('2026-05-01') }
  const subscription = (
    paidFor: ShareInput['paidFor'],
    splitMode: SplitMode = 'EVENLY',
  ): ShareInput => ({
    id: 'x',
    amount: 3000,
    splitMode,
    paidFor,
    period: april,
  })

  it('charges a participant who left mid-period only for their days', () => {
    const shares = getExpenseShares(
      subscription([
        { participantId: 'a', shares: 1 },
        // Active 1 to 10 April: 10 of 30 days, so a third of a full share.
        { participantId: 'b', shares: 1, activeUntil: d('2026-04-10') },
      ]),
    )
    expect(shares.get('a')).toBe(2250)
    expect(shares.get('b')).toBe(750)
  })

  it('charges a participant who joined mid-period only for their days', () => {
    const shares = getExpenseShares(
      subscription([
        { participantId: 'a', shares: 1 },
        // Active 21 to 30 April: 10 days.
        { participantId: 'b', shares: 1, activeFrom: d('2026-04-21') },
      ]),
    )
    expect(shares.get('b')).toBe(750)
  })

  it('weights shares by active days', () => {
    const shares = getExpenseShares(
      subscription(
        [
          { participantId: 'a', shares: 200 },
          { participantId: 'b', shares: 100, activeUntil: d('2026-04-15') },
        ],
        'BY_SHARES',
      ),
    )
    // a: 2 × 30 = 60 day-shares, b: 1 × 15 = 15, so b pays 15/75.
    expect(shares.get('b')).toBe(600)
    expect(shares.get('a')).toBe(2400)
  })

  it('charges nothing to a participant outside the period', () => {
    const shares = getExpenseShares(
      subscription([
        { participantId: 'a', shares: 1 },
        { participantId: 'b', shares: 1, activeUntil: d('2026-03-31') },
      ]),
    )
    expect(shares.get('a')).toBe(3000)
    expect(shares.get('b')).toBe(0)
  })

  it('falls back to the plain split when nobody is active', () => {
    const shares = getExpenseShares(
      subscription([
        { participantId: 'a', shares: 1, activeFrom: d('2026-06-01') },
        { participantId: 'b', shares: 1, activeFrom: d('2026-06-01') },
      ]),
    )
    expect(shares.get('a')! + shares.get('b')!).toBe(3000)
  })

  it('ignores active dates without a period', () => {
    const shares = getExpenseShares({
      ...subscription([
        { participantId: 'a', shares: 1 },
        { participantId: 'b', shares: 1, activeUntil: d('2026-04-10') },
      ]),
      period: null,
    })
    expect(shares.get('b')).toBe(1500)
  })
})
