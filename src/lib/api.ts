import {
  ActivityType,
  Expense,
  Participant,
  Prisma,
  RecurrenceRule,
} from '@/generated/prisma/client'
import { getBalances } from '@/lib/balances'
import {
  isActiveParticipant,
  nextOccurrenceParticipants,
  participantCanPay,
  participantCanShare,
} from '@/lib/participants'
import { prisma } from '@/lib/prisma'
import { randomId } from '@/lib/random'
import { nextRecurringDate, usesAnchorDay } from '@/lib/recurrence'
import {
  ExpenseFormValues,
  GroupFormValues,
  MAX_GROUP_PARTICIPANTS,
} from '@/lib/schemas'
import { TRPCError } from '@trpc/server'

// Re-exported for backwards compatibility with existing server-side importers.
export { randomId }

async function withGroupWrite<T>(
  groupId: string,
  write: (transaction: Prisma.TransactionClient) => Promise<T>,
  timeout?: number,
) {
  return prisma.$transaction(
    async (transaction) => {
      // Lock the group before checking membership or changing expense references.
      await transaction.$queryRaw`SELECT id FROM "Group" WHERE id = ${groupId} FOR NO KEY UPDATE`
      return write(transaction)
    },
    { timeout },
  )
}

function checkExpenseParticipants(
  participants: Participant[],
  values: ExpenseFormValues,
  existing?: NonNullable<Awaited<ReturnType<typeof getExpense>>>,
) {
  const payer = participants.find(({ id }) => id === values.paidBy)
  const canShare = new Set(
    participants
      .filter((participant) =>
        participantCanShare(participant, values.isReimbursement, existing),
      )
      .map(({ id }) => id),
  )
  if (
    !payer ||
    !participantCanPay(payer, values.isReimbursement, existing) ||
    values.paidFor.some(({ participant }) => !canShare.has(participant))
  ) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'A participant is unavailable for this expense.',
    })
  }
}

export async function createGroup(groupFormValues: GroupFormValues) {
  return prisma.group.create({
    data: {
      id: randomId(),
      name: groupFormValues.name,
      information: groupFormValues.information,
      currency: groupFormValues.currency,
      currencyCode: groupFormValues.currencyCode,
      participants: {
        createMany: {
          data: groupFormValues.participants.map(({ name }) => ({
            id: randomId(),
            name,
          })),
        },
      },
    },
    include: { participants: true },
  })
}

export async function createExpense(
  expenseFormValues: ExpenseFormValues,
  groupId: string,
  participantId?: string,
  // The expense form mints the id up front so the split it previews is the
  // one the saved expense gets (the id seeds who takes the leftover minor
  // unit, see `getExpenseShares`).
  expenseId: string = randomId(),
): Promise<Expense> {
  return withGroupWrite(groupId, async (transaction) => {
    const group = await getGroup(groupId, transaction)
    if (!group) throw new Error(`Invalid group ID: ${groupId}`)

    checkExpenseParticipants(group.participants, expenseFormValues)

    await logActivity(
      groupId,
      ActivityType.CREATE_EXPENSE,
      {
        participantId,
        expenseId,
        data: expenseFormValues.title,
      },
      transaction,
    )

    const isCreateRecurrence =
      expenseFormValues.recurrenceRule !== RecurrenceRule.NONE
    const recurringExpenseLinkPayload = createPayloadForNewRecurringExpenseLink(
      expenseFormValues.recurrenceRule,
      expenseFormValues.expenseDate,
      groupId,
    )

    return transaction.expense.create({
      data: {
        id: expenseId,
        groupId,
        expenseDate: expenseFormValues.expenseDate,
        categoryId: expenseFormValues.category,
        amount: expenseFormValues.amount,
        originalAmount: expenseFormValues.originalAmount,
        originalCurrency: expenseFormValues.originalCurrency,
        conversionRate: expenseFormValues.conversionRate,
        title: expenseFormValues.title,
        paidById: expenseFormValues.paidBy,
        splitMode: expenseFormValues.splitMode,
        recurrenceRule: expenseFormValues.recurrenceRule,
        recurringExpenseLink: {
          ...(isCreateRecurrence
            ? {
                create: recurringExpenseLinkPayload,
              }
            : {}),
        },
        paidFor: {
          createMany: {
            data: expenseFormValues.paidFor.map((paidFor) => ({
              participantId: paidFor.participant,
              shares: paidFor.shares,
            })),
          },
        },
        isReimbursement: expenseFormValues.isReimbursement,
        documents: {
          createMany: {
            data: expenseFormValues.documents.map((doc) => ({
              id: randomId(),
              url: doc.url,
              width: doc.width,
              height: doc.height,
            })),
          },
        },
        notes: expenseFormValues.notes,
      },
    })
  })
}

export async function deleteExpense(
  groupId: string,
  expenseId: string,
  participantId?: string,
) {
  return withGroupWrite(groupId, async (transaction) => {
    const existingExpense = await getExpense(groupId, expenseId, transaction)
    if (!existingExpense) throw new Error('Expense not found')
    await logActivity(
      groupId,
      ActivityType.DELETE_EXPENSE,
      {
        participantId,
        expenseId,
        data: existingExpense.title,
      },
      transaction,
    )

    await transaction.expense.delete({
      where: { id: expenseId },
      include: { paidFor: true, paidBy: true },
    })
  })
}

// Instead of deleting a group and all its data right away, it is scheduled for
// deletion, and can be restored during this grace period. Once it is over, the
// group is purged by src/lib/group-deletion.ts.
const GROUP_DELETION_GRACE_PERIOD_MS = 30 * 24 * 60 * 60 * 1000

export async function scheduleGroupDeletion(
  groupId: string,
  groupName: string,
  participantId?: string,
) {
  // A single conditional update, so that two concurrent requests cannot both
  // succeed, nor push the deletion date back.
  const { count } = await prisma.group.updateMany({
    where: { id: groupId, name: groupName, deleteAt: null },
    data: { deleteAt: new Date(Date.now() + GROUP_DELETION_GRACE_PERIOD_MS) },
  })
  if (count === 0) {
    const group = await getGroup(groupId)
    if (!group) throw new Error('Invalid group ID')
    if (group.deleteAt)
      throw new Error('Group is already scheduled for deletion')
    throw new Error('Group name does not match')
  }

  await logActivity(groupId, ActivityType.SCHEDULE_GROUP_DELETION, {
    participantId,
  })
}

export async function restoreGroup(groupId: string, participantId?: string) {
  // Once its deletion date has passed, the group may be being purged: it can
  // no longer be restored.
  const { count } = await prisma.group.updateMany({
    where: { id: groupId, deleteAt: { gt: new Date() } },
    data: { deleteAt: null },
  })
  if (count === 0)
    throw new Error(
      'Group is not scheduled for deletion, or can no longer be restored',
    )

  await logActivity(groupId, ActivityType.RESTORE_GROUP, { participantId })
}

export async function getGroupExpensesParticipants(
  groupId: string,
  transaction: Prisma.TransactionClient = prisma,
) {
  const participants = await transaction.participant.findMany({
    where: {
      groupId,
      OR: [{ expensesPaidBy: { some: {} } }, { expensesPaidFor: { some: {} } }],
    },
    select: { id: true },
  })
  return participants.map(({ id }) => id)
}

export async function getGroups(groupIds: string[]) {
  return (
    await prisma.group.findMany({
      where: { id: { in: groupIds } },
      include: { _count: { select: { participants: true } } },
    })
  ).map((group) => ({
    ...group,
    createdAt: group.createdAt.toISOString(),
  }))
}

export async function updateExpense(
  groupId: string,
  expenseId: string,
  expenseFormValues: ExpenseFormValues,
  participantId?: string,
) {
  return withGroupWrite(groupId, async (transaction) => {
    const group = await getGroup(groupId, transaction)
    if (!group) throw new Error(`Invalid group ID: ${groupId}`)

    const existingExpense = await getExpense(groupId, expenseId, transaction)
    if (!existingExpense) throw new Error(`Invalid expense ID: ${expenseId}`)

    checkExpenseParticipants(
      group.participants,
      expenseFormValues,
      existingExpense,
    )

    await logActivity(
      groupId,
      ActivityType.UPDATE_EXPENSE,
      {
        participantId,
        expenseId,
        data: expenseFormValues.title,
      },
      transaction,
    )

    const isDeleteRecurrenceExpenseLink =
      existingExpense.recurrenceRule !== RecurrenceRule.NONE &&
      expenseFormValues.recurrenceRule === RecurrenceRule.NONE &&
      existingExpense.recurringExpenseLink?.nextExpenseCreatedAt === null

    const expenseDateChanged =
      existingExpense.expenseDate.getUTCFullYear() !==
        expenseFormValues.expenseDate.getUTCFullYear() ||
      existingExpense.expenseDate.getUTCMonth() !==
        expenseFormValues.expenseDate.getUTCMonth() ||
      existingExpense.expenseDate.getUTCDate() !==
        expenseFormValues.expenseDate.getUTCDate()
    const isUpdateRecurrenceExpenseLink =
      existingExpense.recurringExpenseLink?.nextExpenseCreatedAt === null &&
      existingExpense.recurringExpenseLink.stoppedAt === null &&
      expenseFormValues.recurrenceRule !== RecurrenceRule.NONE &&
      (existingExpense.recurrenceRule !== expenseFormValues.recurrenceRule ||
        expenseDateChanged)
    const isCreateRecurrenceExpenseLink =
      existingExpense.recurrenceRule === RecurrenceRule.NONE &&
      expenseFormValues.recurrenceRule !== RecurrenceRule.NONE &&
      existingExpense.recurringExpenseLink === null

    const newRecurringExpenseLink = createPayloadForNewRecurringExpenseLink(
      expenseFormValues.recurrenceRule,
      expenseFormValues.expenseDate,
      groupId,
    )

    const updatedAnchorDay = usesAnchorDay(expenseFormValues.recurrenceRule)
      ? expenseFormValues.expenseDate.getUTCDate()
      : null
    const updatedRecurrenceExpenseLinkNextExpenseDate = nextRecurringDate(
      expenseFormValues.recurrenceRule,
      expenseFormValues.expenseDate,
      updatedAnchorDay,
    )

    return transaction.expense.update({
      where: { id: expenseId },
      data: {
        expenseDate: expenseFormValues.expenseDate,
        amount: expenseFormValues.amount,
        originalAmount: expenseFormValues.originalAmount,
        originalCurrency: expenseFormValues.originalCurrency,
        conversionRate: expenseFormValues.conversionRate,
        title: expenseFormValues.title,
        categoryId: expenseFormValues.category,
        paidById: expenseFormValues.paidBy,
        splitMode: expenseFormValues.splitMode,
        recurrenceRule: expenseFormValues.recurrenceRule,
        paidFor: {
          create: expenseFormValues.paidFor
            .filter(
              (p) =>
                !existingExpense.paidFor.some(
                  (pp) => pp.participantId === p.participant,
                ),
            )
            .map((paidFor) => ({
              participantId: paidFor.participant,
              shares: paidFor.shares,
            })),
          update: expenseFormValues.paidFor.map((paidFor) => ({
            where: {
              expenseId_participantId: {
                expenseId,
                participantId: paidFor.participant,
              },
            },
            data: {
              shares: paidFor.shares,
            },
          })),
          deleteMany: existingExpense.paidFor.filter(
            (paidFor) =>
              !expenseFormValues.paidFor.some(
                (pf) => pf.participant === paidFor.participantId,
              ),
          ),
        },
        recurringExpenseLink: {
          ...(isCreateRecurrenceExpenseLink
            ? {
                create: newRecurringExpenseLink,
              }
            : {}),
          ...(isUpdateRecurrenceExpenseLink
            ? {
                update: {
                  nextExpenseDate: updatedRecurrenceExpenseLinkNextExpenseDate,
                  anchorDay: updatedAnchorDay,
                },
              }
            : {}),
          delete: isDeleteRecurrenceExpenseLink,
        },
        isReimbursement: expenseFormValues.isReimbursement,
        documents: {
          connectOrCreate: expenseFormValues.documents.map((doc) => ({
            create: doc,
            where: { id: doc.id },
          })),
          deleteMany: existingExpense.documents
            .filter(
              (existingDoc) =>
                !expenseFormValues.documents.some(
                  (doc) => doc.id === existingDoc.id,
                ),
            )
            .map((doc) => ({
              id: doc.id,
            })),
        },
        notes: expenseFormValues.notes,
      },
    })
  })
}

export async function updateGroup(
  groupId: string,
  groupFormValues: GroupFormValues,
  participantId?: string,
) {
  return withGroupWrite(groupId, async (transaction) => {
    const existingGroup = await getGroup(groupId, transaction)
    if (!existingGroup) throw new Error('Invalid group ID')

    const proposed = new Map(
      groupFormValues.participants.map((p) => [p.id, p.name]),
    )
    const activeOmissions = existingGroup.participants.filter(
      (p) => isActiveParticipant(p) && !proposed.has(p.id),
    )
    const protectedIds =
      activeOmissions.length > 0
        ? await getGroupExpensesParticipants(groupId, transaction)
        : []
    if (activeOmissions.some(({ id }) => protectedIds.includes(id))) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'A participant with expenses cannot be removed.',
      })
    }

    const newParticipants = groupFormValues.participants.filter(
      (p) => p.id === undefined,
    )
    const removed = new Set(activeOmissions.map(({ id }) => id))
    const retained = existingGroup.participants.filter(
      ({ id }) => !removed.has(id),
    )
    if (
      !retained.some((p) => isActiveParticipant(p)) &&
      newParticipants.length === 0
    ) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'The group must have at least one active participant.',
      })
    }
    const names = [
      ...retained.map((p) => proposed.get(p.id) ?? p.name),
      ...newParticipants.map(({ name }) => name),
    ]
    if (names.length > MAX_GROUP_PARTICIPANTS) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'The group has reached its participant limit.',
      })
    }
    if (new Set(names).size !== names.length) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'Participant names must be unique.',
      })
    }
    await logActivity(
      groupId,
      ActivityType.UPDATE_GROUP,
      { participantId },
      transaction,
    )

    return transaction.group.update({
      where: { id: groupId },
      data: {
        name: groupFormValues.name,
        information: groupFormValues.information,
        currency: groupFormValues.currency,
        currencyCode: groupFormValues.currencyCode,
        participants: {
          deleteMany: { id: { in: [...removed] } },
          updateMany: groupFormValues.participants
            .filter((participant) => participant.id !== undefined)
            .map((participant) => ({
              where: { id: participant.id },
              data: {
                name: participant.name,
              },
            })),
          createMany: {
            data: newParticipants.map((participant) => ({
              id: randomId(),
              name: participant.name,
            })),
          },
        },
      },
    })
  })
}

export async function getGroup(
  groupId: string,
  transaction: Prisma.TransactionClient = prisma,
) {
  return transaction.group.findUnique({
    where: { id: groupId },
    include: { participants: true },
  })
}

export async function getCategories() {
  return prisma.category.findMany()
}

export async function getGroupExpenses(
  groupId: string,
  options?: { offset?: number; length?: number; filter?: string },
) {
  await createRecurringExpenses(groupId)
  return listGroupExpenses(groupId, options)
}

function listGroupExpenses(
  groupId: string,
  options?: { offset?: number; length?: number; filter?: string },
) {
  return prisma.expense.findMany({
    select: {
      amount: true,
      category: true,
      createdAt: true,
      expenseDate: true,
      id: true,
      isReimbursement: true,
      originalAmount: true,
      originalCurrency: true,
      paidBy: { select: { id: true, name: true } },
      paidFor: {
        select: {
          participant: { select: { id: true, name: true } },
          shares: true,
        },
      },
      splitMode: true,
      recurrenceRule: true,
      title: true,
      _count: { select: { documents: true } },
    },
    where: {
      groupId,
      // Search matches the title or the notes (#601).
      OR: options?.filter
        ? [
            { title: { contains: options.filter, mode: 'insensitive' } },
            { notes: { contains: options.filter, mode: 'insensitive' } },
          ]
        : undefined,
    },
    orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
    skip: options && options.offset,
    take: options && options.length,
  })
}

export async function getGroupExpenseCount(groupId: string) {
  return prisma.expense.count({ where: { groupId } })
}

/**
 * Returns the currently active recurring expenses of a group: the latest frame
 * of every ongoing recurring series. Each materialized frame keeps its own
 * `recurringExpenseLink`, but only the current frame's link is still "open"
 * (`nextExpenseCreatedAt` is null) — past frames have it set once their
 * successor is created (see `createRecurringExpenses`). Filtering on the open
 * link ensures a single subscription is counted only once. Used for recurring
 * stats (#508).
 */
export async function getActiveRecurringExpenses(groupId: string) {
  await createRecurringExpenses(groupId)

  return prisma.expense.findMany({
    select: {
      id: true,
      title: true,
      amount: true,
      category: true,
      recurrenceRule: true,
      isReimbursement: true,
    },
    where: {
      groupId,
      isReimbursement: false,
      recurrenceRule: { not: RecurrenceRule.NONE },
      recurringExpenseLink: {
        is: { nextExpenseCreatedAt: null, stoppedAt: null },
      },
    },
    orderBy: { amount: 'desc' },
  })
}

export async function getExpense(
  groupId: string,
  expenseId: string,
  transaction: Prisma.TransactionClient = prisma,
) {
  return transaction.expense.findUnique({
    where: { id: expenseId, groupId },
    include: {
      paidBy: true,
      paidFor: true,
      category: true,
      documents: true,
      recurringExpenseLink: true,
    },
  })
}

export async function getActivities(
  groupId: string,
  options?: { offset?: number; length?: number },
) {
  const activities = await prisma.activity.findMany({
    where: { groupId },
    orderBy: [{ time: 'desc' }],
    skip: options?.offset,
    take: options?.length,
  })

  const expenseIds = activities
    .map((activity) => activity.expenseId)
    .filter(Boolean)
  const expenses = await prisma.expense.findMany({
    where: {
      groupId,
      id: { in: expenseIds },
    },
  })

  return activities.map((activity) => ({
    ...activity,
    expense:
      activity.expenseId !== null
        ? expenses.find((expense) => expense.id === activity.expenseId)
        : undefined,
  }))
}

export async function logActivity(
  groupId: string,
  activityType: ActivityType,
  extra?: { participantId?: string; expenseId?: string; data?: string },
  transaction: Prisma.TransactionClient = prisma,
) {
  return transaction.activity.create({
    data: {
      id: randomId(),
      groupId,
      activityType,
      ...extra,
    },
  })
}

const openRecurringLink = {
  nextExpenseCreatedAt: null,
  stoppedAt: null,
  currentFrameExpense: { recurrenceRule: { not: RecurrenceRule.NONE } },
} satisfies Prisma.RecurringExpenseLinkWhereInput

function today() {
  return new Date(new Date().toISOString().slice(0, 10))
}

export async function getParticipantLeavePreview(
  groupId: string,
  participantId: string,
) {
  const [group, expenses, links] = await Promise.all([
    getGroup(groupId),
    listGroupExpenses(groupId),
    prisma.recurringExpenseLink.findMany({
      where: { ...openRecurringLink, groupId },
      include: { currentFrameExpense: { include: { paidFor: true } } },
    }),
  ])
  if (!group?.participants.some((p) => p.id === participantId)) {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'Participant not found.',
    })
  }

  const leftAt = today()
  const afterLeave = group.participants.map((p) =>
    p.id === participantId ? { ...p, leftAt } : p,
  )
  const effects = links.flatMap<{
    id: string
    title: string
    effect: 'stop' | 'redistribute'
  }>(({ id, currentFrameExpense: template, nextExpenseDate }) => {
    const date = nextExpenseDate < leftAt ? leftAt : nextExpenseDate
    const before = nextOccurrenceParticipants(
      template,
      group.participants,
      date,
    )
    const after = nextOccurrenceParticipants(template, afterLeave, date)
    if (before.kind === 'stop') return []
    if (after.kind === 'stop')
      return [{ id, title: template.title, effect: 'stop' }]
    return before.paidFor.length === after.paidFor.length
      ? []
      : [{ id, title: template.title, effect: 'redistribute' }]
  })

  return { balance: getBalances(expenses)[participantId]?.total ?? 0, effects }
}

export async function setParticipantStatus({
  groupId,
  participantId,
  status,
}: {
  groupId: string
  participantId: string
  status: 'active' | 'left'
}) {
  const leaving = status === 'left'
  return withGroupWrite(
    groupId,
    async (transaction) => {
      const group = await getGroup(groupId, transaction)
      const participant = group?.participants.find(
        ({ id }) => id === participantId,
      )
      if (!group || !participant) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Participant not found.',
        })
      }

      if (isActiveParticipant(participant) !== leaving) return
      if (
        leaving &&
        !group.participants.some(
          (p) => p.id !== participantId && isActiveParticipant(p),
        )
      ) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'The group must have at least one active participant.',
        })
      }

      if (!leaving) {
        await createRecurringExpenses(groupId, transaction)
      }
      await transaction.participant.update({
        where: { id: participantId },
        data: { leftAt: leaving ? today() : null },
      })
      await logActivity(
        groupId,
        leaving
          ? ActivityType.PARTICIPANT_LEFT
          : ActivityType.PARTICIPANT_REACTIVATED,
        { participantId, data: participant.name },
        transaction,
      )
    },
    leaving ? undefined : 30_000,
  )
}

async function createRecurringExpenses(
  groupId: string,
  transaction?: Prisma.TransactionClient,
) {
  const now = new Date()
  const dueLinks = await (transaction ?? prisma).recurringExpenseLink.findMany({
    where: { ...openRecurringLink, groupId, nextExpenseDate: { lte: now } },
    select: { id: true },
  })

  for (const dueLink of dueLinks) {
    let linkId: string | null = dueLink.id
    while (linkId) {
      const currentLinkId: string = linkId
      linkId = transaction
        ? await materializeOccurrence(transaction, groupId, currentLinkId, now)
        : await withGroupWrite(groupId, (tx) =>
            materializeOccurrence(tx, groupId, currentLinkId, now),
          ).catch((error: unknown) => {
            console.error(
              'Failed to create a recurring expense for link %s',
              currentLinkId,
              error,
            )
            return null
          })
    }
  }
}

async function materializeOccurrence(
  transaction: Prisma.TransactionClient,
  groupId: string,
  linkId: string,
  now: Date,
) {
  const link = await transaction.recurringExpenseLink.findUnique({
    where: { ...openRecurringLink, id: linkId, nextExpenseDate: { lte: now } },
    include: {
      currentFrameExpense: { include: { paidFor: true, documents: true } },
    },
  })
  if (!link) return null

  const group = await getGroup(groupId, transaction)
  if (!group) return null
  const { currentFrameExpense: template, nextExpenseDate: expenseDate } = link
  const { id, paidFor, documents, ...expenseData } = template
  const rule = template.recurrenceRule
  if (!rule || rule === RecurrenceRule.NONE) return null

  const next = nextOccurrenceParticipants(
    template,
    group.participants,
    expenseDate,
  )
  if (next.kind === 'stop') {
    await transaction.recurringExpenseLink.update({
      where: { id: linkId },
      data: { stoppedAt: now },
    })
    return null
  }

  const anchorDay =
    link.anchorDay ??
    (usesAnchorDay(rule) ? template.expenseDate.getUTCDate() : null)
  const nextLinkId = randomId()
  const occurrence = await transaction.expense.create({
    data: {
      ...expenseData,
      id: randomId(),
      expenseDate,
      paidFor: {
        createMany: {
          data: next.paidFor.map(({ participantId, shares }) => ({
            participantId,
            shares,
          })),
        },
      },
      documents: {
        createMany: {
          data: documents.map(({ url, width, height }) => ({
            id: randomId(),
            url,
            width,
            height,
          })),
        },
      },
      recurringExpenseLink: {
        create: {
          groupId,
          id: nextLinkId,
          nextExpenseDate: nextRecurringDate(rule, expenseDate, anchorDay),
          anchorDay,
        },
      },
    },
  })
  await transaction.recurringExpenseLink.update({
    where: { id: linkId },
    data: { nextExpenseCreatedAt: occurrence.createdAt, anchorDay },
  })
  return nextLinkId
}

function createPayloadForNewRecurringExpenseLink(
  recurrenceRule: RecurrenceRule,
  priorDateToNextRecurrence: Date,
  groupId: string,
) {
  const anchorDay = usesAnchorDay(recurrenceRule)
    ? priorDateToNextRecurrence.getUTCDate()
    : null
  const nextExpenseDate = nextRecurringDate(
    recurrenceRule,
    priorDateToNextRecurrence,
    anchorDay,
  )

  const recurringExpenseLinkId = randomId()
  const recurringExpenseLinkPayload = {
    id: recurringExpenseLinkId,
    groupId: groupId,
    nextExpenseDate: nextExpenseDate,
    anchorDay,
  }

  return recurringExpenseLinkPayload
}
