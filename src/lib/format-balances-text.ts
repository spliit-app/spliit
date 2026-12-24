import { Participant } from '@/generated/prisma/browser'
import { Balances, Reimbursement } from '@/lib/balances'
import { Currency } from '@/lib/currency'
import { formatCurrency } from '@/lib/utils'

export type BalancesTextLabels = {
  balancesHeading: string
  reimbursementsHeading: string
  noReimbursements: string
  owesLine: (from: string, to: string, amount: string) => string
}

type FormatBalancesAsTextOptions = {
  groupName: string
  balances: Balances
  reimbursements: Reimbursement[]
  participants: Pick<Participant, 'id' | 'name'>[]
  currency: Currency
  locale: string
  labels: BalancesTextLabels
}

export function formatBalancesAsText({
  groupName,
  balances,
  reimbursements,
  participants,
  currency,
  locale,
  labels,
}: FormatBalancesAsTextOptions): string {
  const participantNames = new Map(participants.map((p) => [p.id, p.name]))
  const resolveName = (id: string) => participantNames.get(id) ?? id

  const lines: string[] = [groupName, '', labels.balancesHeading]

  for (const participant of participants) {
    const rawTotal = balances[participant.id]?.total ?? 0
    const total = rawTotal === 0 ? 0 : rawTotal
    const formattedAmount = formatCurrency(currency, total, locale)
    const displayAmount = total > 0 ? `+${formattedAmount}` : formattedAmount
    lines.push(`- ${participant.name}: ${displayAmount}`)
  }

  lines.push('', labels.reimbursementsHeading)

  if (reimbursements.length === 0) {
    lines.push(labels.noReimbursements)
  } else {
    for (const reimbursement of reimbursements) {
      const amount = formatCurrency(currency, reimbursement.amount, locale)
      lines.push(
        `- ${labels.owesLine(
          resolveName(reimbursement.from),
          resolveName(reimbursement.to),
          amount,
        )}`,
      )
    }
  }

  return lines.join('\n')
}
