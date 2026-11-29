import type { SplitMode } from '@/generated/prisma/browser'

type Membership = { id: string; leftAt: Date | null }
type Share = { participantId: string; shares: number }
type ExpenseParticipants = { paidById: string; paidFor: Share[] }

export function isActiveParticipant(
  participant: Pick<Membership, 'leftAt'>,
  date?: Date,
) {
  return (
    participant.leftAt == null ||
    (date !== undefined && date < participant.leftAt)
  )
}

export function participantCanPay(
  participant: Membership,
  isReimbursement: boolean,
  existing?: ExpenseParticipants,
) {
  return (
    isReimbursement ||
    isActiveParticipant(participant) ||
    existing?.paidById === participant.id
  )
}

export function participantCanShare(
  participant: Membership,
  isReimbursement: boolean,
  existing?: ExpenseParticipants,
) {
  return (
    isReimbursement ||
    isActiveParticipant(participant) ||
    (existing?.paidFor.some(
      ({ participantId }) => participantId === participant.id,
    ) ??
      false)
  )
}

export function participantName(
  participant: Pick<Membership, 'leftAt'> & { name: string },
  formatLeft: (name: string) => string,
) {
  return isActiveParticipant(participant)
    ? participant.name
    : formatLeft(participant.name)
}

export function nextOccurrenceParticipants(
  template: ExpenseParticipants & { splitMode: SplitMode },
  participants: Membership[],
  date: Date,
): { kind: 'stop' } | { kind: 'copy'; paidFor: Share[] } {
  const eligible = new Set(
    participants
      .filter((p) => isActiveParticipant(p, date))
      .map(({ id }) => id),
  )
  const paidFor = template.paidFor.filter(({ participantId }) =>
    eligible.has(participantId),
  )
  if (!eligible.has(template.paidById) || paidFor.length === 0) {
    return { kind: 'stop' }
  }
  if (
    paidFor.length !== template.paidFor.length &&
    (template.splitMode === 'BY_AMOUNT' ||
      template.splitMode === 'BY_PERCENTAGE')
  ) {
    return { kind: 'stop' }
  }
  return { kind: 'copy', paidFor }
}
