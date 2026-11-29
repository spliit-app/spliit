import {
  isActiveParticipant,
  nextOccurrenceParticipants,
  participantCanPay,
  participantCanShare,
} from './participants'

const alice = { id: 'alice', leftAt: null }
const carol = { id: 'carol', leftAt: new Date('2025-02-03') }

it('keeps a former participant eligible only in their existing expense roles or for reimbursements', () => {
  const historical = {
    paidById: carol.id,
    paidFor: [{ participantId: alice.id, shares: 100 }],
  }
  expect(participantCanPay(carol, false)).toBe(false)
  expect(participantCanShare(carol, false)).toBe(false)
  expect(participantCanPay(carol, false, historical)).toBe(true)
  expect(participantCanShare(carol, false, historical)).toBe(false)
  expect(participantCanPay(carol, true)).toBe(true)
  expect(participantCanShare(carol, true)).toBe(true)
})

it('applies the leave date starting on the recorded UTC day', () => {
  expect(isActiveParticipant(carol, new Date('2025-02-02T23:59:59Z'))).toBe(
    true,
  )
  expect(isActiveParticipant(carol, new Date('2025-02-03T00:00:00Z'))).toBe(
    false,
  )
})

it('stops a recurring expense if no eligible sharer remains', () => {
  expect(
    nextOccurrenceParticipants(
      {
        paidById: alice.id,
        paidFor: [{ participantId: carol.id, shares: 100 }],
        splitMode: 'EVENLY',
      },
      [alice, carol],
      new Date('2025-03-01'),
    ),
  ).toEqual({ kind: 'stop' })
})
