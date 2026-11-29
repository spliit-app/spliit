'use client'

import { ActiveUserBalance } from '@/app/groups/[groupId]/expenses/active-user-balance'
import { CategoryIcon } from '@/app/groups/[groupId]/expenses/category-icon'
import { DocumentsCount } from '@/app/groups/[groupId]/expenses/documents-count'
import { Button } from '@/components/ui/button'
import { Participant } from '@/generated/prisma/browser'
import { Locale } from '@/i18n/request'
import { getGroupExpenses } from '@/lib/api'
import { Currency, getCurrency } from '@/lib/currency'
import { isActiveParticipant, participantName } from '@/lib/participants'
import { cn, formatCurrency, formatDateOnly } from '@/lib/utils'
import { ChevronRight } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Fragment } from 'react'

type Expense = Awaited<ReturnType<typeof getGroupExpenses>>[number]

function Participants({
  expense,
  participants,
}: {
  expense: Expense
  participants: Participant[]
}) {
  const t = useTranslations('ExpenseCard')
  const tParticipant = useTranslations('ParticipantStatus')
  const activeIds = new Set(
    participants.filter((p) => isActiveParticipant(p)).map(({ id }) => id),
  )
  const label = ({ id, name }: { id: string; name: string }) => {
    const participant = participants.find((p) => p.id === id)
    return participant
      ? participantName(participant, (name) =>
          tParticipant('nameLeft', { name }),
        )
      : name
  }
  const key = expense.amount > 0 ? 'paidBy' : 'receivedBy'
  const paidFor =
    activeIds.size >= 4 &&
    expense.paidFor.length === activeIds.size &&
    expense.paidFor.every(({ participant }) =>
      activeIds.has(participant.id),
    ) ? (
      <strong>{t('everyone')}</strong>
    ) : (
      expense.paidFor.map(({ participant }, index) => (
        <Fragment key={participant.id}>
          {index !== 0 && <>, </>}
          <strong>{label(participant)}</strong>
        </Fragment>
      ))
    )

  const summary = t.rich(key, {
    strong: (chunks) => <strong>{chunks}</strong>,
    paidBy: label(expense.paidBy),
    paidFor: () => paidFor,
    forCount: expense.paidFor.length,
  })
  return <>{summary}</>
}

type Props = {
  expense: Expense
  currency: Currency
  groupId: string
  participants: Participant[]
}

export function ExpenseCard({
  expense,
  currency,
  groupId,
  participants,
}: Props) {
  const router = useRouter()
  const locale = useLocale() as Locale

  const originalAmount =
    expense.originalAmount != null &&
    expense.originalCurrency &&
    expense.originalCurrency !== currency.code
      ? formatCurrency(
          getCurrency(expense.originalCurrency, locale),
          expense.originalAmount,
          locale,
        )
      : null

  return (
    <div
      key={expense.id}
      data-testid="expense-card"
      data-expense-id={expense.id}
      className={cn(
        'flex justify-between sm:mx-6 px-4 sm:rounded-lg sm:pr-2 sm:pl-4 py-4 text-sm cursor-pointer hover:bg-accent gap-1 items-stretch',
        expense.isReimbursement && 'italic',
      )}
      onClick={() => {
        router.push(`/groups/${groupId}/expenses/${expense.id}/edit`)
      }}
    >
      <CategoryIcon
        category={expense.category}
        className="w-4 h-4 mr-2 mt-0.5 text-muted-foreground"
      />
      <div className="flex-1">
        <div className={cn('mb-1', expense.isReimbursement && 'italic')}>
          {expense.title}
        </div>
        <div className="text-xs text-muted-foreground">
          <Participants expense={expense} participants={participants} />
        </div>
        <div className="text-xs text-muted-foreground">
          <ActiveUserBalance {...{ groupId, currency, expense }} />
        </div>
      </div>
      <div className="flex flex-col justify-between items-end">
        <div
          className={cn(
            'tabular-nums whitespace-nowrap',
            expense.isReimbursement ? 'italic' : 'font-bold',
          )}
        >
          {formatCurrency(currency, expense.amount, locale)}
        </div>
        {originalAmount && (
          <div className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">
            {originalAmount}
          </div>
        )}
        <div className="text-xs text-muted-foreground">
          <DocumentsCount count={expense._count.documents} />
        </div>
        <div className="text-xs text-muted-foreground">
          {formatDateOnly(expense.expenseDate, locale, { dateStyle: 'medium' })}
        </div>
      </div>
      <Button
        size="icon"
        variant="link"
        className="self-center hidden sm:flex"
        asChild
      >
        <Link href={`/groups/${groupId}/expenses/${expense.id}/edit`}>
          <ChevronRight className="w-4 h-4" />
        </Link>
      </Button>
    </div>
  )
}
