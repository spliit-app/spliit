import { APIRequestContext } from '@playwright/test'
import superjson from 'superjson'
import { daysAgo, uniqueSuffix } from './app'
import { expect, test } from './fixtures'

function mutate(request: APIRequestContext, procedure: string, input: object) {
  return request.post(`/api/trpc/groups.${procedure}`, {
    data: superjson.serialize(input),
  })
}

function query(request: APIRequestContext, procedure: string, input: object) {
  return request.get(`/api/trpc/groups.${procedure}`, {
    params: { input: JSON.stringify(superjson.serialize(input)) },
  })
}

function changeStatus(
  request: APIRequestContext,
  groupId: string,
  participantId: string,
  status: 'left' | 'active',
) {
  return mutate(request, 'setParticipantStatus', {
    groupId,
    participantId,
    status,
  })
}

async function exportedGroup(request: APIRequestContext, groupId: string) {
  const response = await request.get(`/groups/${groupId}/expenses/export/json`)
  expect(response.ok()).toBeTruthy()
  return response.json()
}

async function createGroup(request: APIRequestContext) {
  const groupFormValues = {
    name: `E2E Leave API ${uniqueSuffix()}`,
    currency: '$',
    currencyCode: 'USD',
    participants: ['Alice', 'Bob', 'Carol'].map((name) => ({ name })),
  }
  const result = await mutate(request, 'create', { groupFormValues })
  expect(result.ok()).toBeTruthy()
  const { groupId } = (await result.json()).result.data.json
  const { participants } = await exportedGroup(request, groupId)
  const byName = new Map<string, { id: string; name: string }>(
    participants.map((p: { id: string; name: string }) => [p.name, p]),
  )
  const alice = byName.get('Alice')
  const bob = byName.get('Bob')
  const carol = byName.get('Carol')
  if (!alice || !bob || !carol) throw new Error('Missing fixture participants')
  return {
    groupId,
    groupFormValues,
    alice,
    bob,
    carol,
  }
}

function expense(paidBy: string, ...paidFor: string[]) {
  return {
    title: 'Shared groceries',
    expenseDate: new Date(daysAgo(1)),
    amount: 9000,
    paidBy,
    paidFor: paidFor.map((participant) => ({ participant, shares: 1 })),
    category: 0,
    splitMode: 'EVENLY',
    isReimbursement: false,
    recurrenceRule: 'NONE',
    saveDefaultSplittingOptions: false,
    documents: [],
  }
}

for (const role of ['payer', 'sharer']) {
  test(`group save refuses to delete a participant who is a ${role}`, async ({
    request,
  }) => {
    const { groupId, groupFormValues, alice, bob, carol } =
      await createGroup(request)
    const created = await mutate(request, 'expenses.create', {
      groupId,
      expenseFormValues:
        role === 'payer'
          ? expense(carol.id, bob.id)
          : expense(bob.id, carol.id),
    })
    expect(created.ok()).toBeTruthy()
    const before = await exportedGroup(request, groupId)
    const save = await mutate(request, 'update', {
      groupId,
      groupFormValues: { ...groupFormValues, participants: [alice, bob] },
    })
    expect.soft(save.status()).toBe(409)
    expect(await exportedGroup(request, groupId)).toEqual(before)
  })
}

test('leave protects former participants from stale group and expense writes', async ({
  request,
}) => {
  const { groupId, groupFormValues, alice, bob, carol } =
    await createGroup(request)
  const created = await mutate(request, 'expenses.create', {
    groupId,
    expenseFormValues: expense(alice.id, bob.id),
  })
  expect(created.ok()).toBeTruthy()
  const { expenseId } = (await created.json()).result.data.json
  const leave = await changeStatus(request, groupId, carol.id, 'left')
  expect(leave.ok()).toBeTruthy()
  const before = await exportedGroup(request, groupId)
  const save = await mutate(request, 'update', {
    groupId,
    groupFormValues: { ...groupFormValues, participants: [alice, bob] },
  })
  expect(save.ok()).toBeTruthy()
  for (const expenseFormValues of [
    expense(carol.id, alice.id),
    expense(alice.id, carol.id),
  ]) {
    const create = await mutate(request, 'expenses.create', {
      groupId,
      expenseFormValues,
    })
    expect(create.status()).toBe(409)
    const update = await mutate(request, 'expenses.update', {
      groupId,
      expenseId,
      expenseFormValues,
    })
    expect(update.status()).toBe(409)
  }
  const after = await exportedGroup(request, groupId)
  expect(after.participants).toHaveLength(before.participants.length)
  expect(after.participants).toEqual(
    expect.arrayContaining(before.participants),
  )
  expect(after.expenses).toEqual(before.expenses)
})

test('concurrent departures keep an active participant and duplicate requests log once', async ({
  request,
}) => {
  const { groupId, alice, bob, carol } = await createGroup(request)
  const first = await Promise.all([
    changeStatus(request, groupId, carol.id, 'left'),
    changeStatus(request, groupId, carol.id, 'left'),
  ])
  expect(first.map((result) => result.status())).toEqual([200, 200])
  const competing = await Promise.all([
    changeStatus(request, groupId, alice.id, 'left'),
    changeStatus(request, groupId, bob.id, 'left'),
  ])
  expect(competing.map((result) => result.status()).sort()).toEqual([200, 409])

  const { participants, activities } = await exportedGroup(request, groupId)
  expect(
    participants.filter(
      ({ leftAt }: { leftAt: string | null }) => leftAt === null,
    ),
  ).toHaveLength(1)
  expect(
    activities.filter(
      ({ participantId }: { participantId: string }) =>
        participantId === carol.id,
    ),
  ).toHaveLength(1)
})

test('a concurrent group save never deletes a committed expense or its shares', async ({
  request,
}) => {
  const { groupId, groupFormValues, alice, bob, carol } =
    await createGroup(request)
  const [create, save] = await Promise.all([
    mutate(request, 'expenses.create', {
      groupId,
      expenseFormValues: expense(alice.id, bob.id, carol.id),
    }),
    mutate(request, 'update', {
      groupId,
      groupFormValues: { ...groupFormValues, participants: [alice, bob] },
    }),
  ])
  expect([create.status(), save.status()].sort()).toEqual([200, 409])
  const { expenses, participants } = await exportedGroup(request, groupId)
  if (create.ok()) {
    expect(expenses).toHaveLength(1)
    expect(expenses[0].paidFor).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ participantId: carol.id }),
      ]),
    )
  } else {
    expect(expenses).toEqual([])
    expect(participants).toHaveLength(2)
  }
})

test('recurring reads use occurrence dates and keep stopped series closed after reactivation', async ({
  request,
}) => {
  const { groupId, alice, bob, carol } = await createGroup(request)
  for (const [title, payer, splitMode, shares] of [
    ['Even rent', alice.id, 'EVENLY', [100, 100]],
    ['Weighted rent', alice.id, 'BY_SHARES', [100, 200]],
    ['Fixed rent', alice.id, 'BY_AMOUNT', [4500, 4500]],
    ['Percentage rent', alice.id, 'BY_PERCENTAGE', [5000, 5000]],
    ['Carol pays rent', carol.id, 'EVENLY', [100, 100]],
  ] as const) {
    const created = await mutate(request, 'expenses.create', {
      groupId,
      expenseFormValues: {
        ...expense(payer, bob.id, carol.id),
        title,
        expenseDate: new Date(daysAgo(2)),
        recurrenceRule: 'DAILY',
        splitMode,
        paidFor: [bob.id, carol.id].map((participant, index) => ({
          participant,
          shares: shares[index],
        })),
      },
    })
    expect(created.ok()).toBeTruthy()
  }

  const preview = await query(request, 'participantLeavePreview', {
    groupId,
    participantId: carol.id,
  })
  expect(preview.ok()).toBeTruthy()
  expect((await preview.json()).result.data.json.effects).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ title: 'Even rent', effect: 'redistribute' }),
      expect.objectContaining({
        title: 'Weighted rent',
        effect: 'redistribute',
      }),
      expect.objectContaining({ title: 'Fixed rent', effect: 'stop' }),
      expect.objectContaining({ title: 'Percentage rent', effect: 'stop' }),
      expect.objectContaining({ title: 'Carol pays rent', effect: 'stop' }),
    ]),
  )
  const original = await exportedGroup(request, groupId)
  expect(original.expenses).toHaveLength(5)
  expect(
    (await changeStatus(request, groupId, carol.id, 'left')).ok(),
  ).toBeTruthy()
  expect((await exportedGroup(request, groupId)).expenses).toEqual(
    original.expenses,
  )

  const reads = await Promise.all([
    query(request, 'expenses.list', { groupId }),
    query(request, 'balances.list', { groupId }),
  ])
  expect(reads.every((response) => response.ok())).toBeTruthy()
  const { expenses } = await exportedGroup(request, groupId)
  expect(expenses).toHaveLength(12)
  for (const item of original.expenses) {
    expect(expenses).toContainEqual(item)
    const matching = expenses.filter(
      (row: typeof item) => row.title === item.title,
    )
    expect(matching[1]).toMatchObject({
      expenseDate: new Date(daysAgo(1)).toISOString(),
      paidFor: item.paidFor,
    })
    if (item.title === 'Even rent' || item.title === 'Weighted rent') {
      expect(matching[2]).toMatchObject({
        expenseDate: new Date(daysAgo(0)).toISOString(),
        paidFor: [{ participantId: bob.id, shares: 100 }],
      })
    } else {
      expect(matching).toHaveLength(2)
    }
  }

  expect(
    (await changeStatus(request, groupId, carol.id, 'active')).ok(),
  ).toBeTruthy()
  expect((await query(request, 'expenses.list', { groupId })).ok()).toBeTruthy()
  expect((await exportedGroup(request, groupId)).expenses).toEqual(expenses)
})

test('reactivation settles any already-due stop and leaves future rent open', async ({
  request,
}) => {
  const { groupId, alice, bob, carol } = await createGroup(request)
  for (const [title, paidBy, expenseDate] of [
    ['Already-due rent', carol.id, daysAgo(1)],
    ['Upcoming rent', alice.id, daysAgo(0)],
  ]) {
    const created = await mutate(request, 'expenses.create', {
      groupId,
      expenseFormValues: {
        ...expense(paidBy, bob.id, carol.id),
        title,
        expenseDate: new Date(expenseDate),
        recurrenceRule: 'DAILY',
      },
    })
    expect(created.ok()).toBeTruthy()
  }
  const original = await exportedGroup(request, groupId)
  expect(
    (await changeStatus(request, groupId, carol.id, 'left')).ok(),
  ).toBeTruthy()
  expect(
    (await changeStatus(request, groupId, carol.id, 'active')).ok(),
  ).toBeTruthy()
  expect((await query(request, 'expenses.list', { groupId })).ok()).toBeTruthy()

  const later = await exportedGroup(request, groupId)
  expect(later.expenses).toEqual(original.expenses)
  const recurring = await query(request, 'stats.overview', { groupId })
  expect(recurring.ok()).toBeTruthy()
  const data = (await recurring.json()).result.data.json.recurring
  expect(data.count).toBe(1)

  const upcoming = original.expenses.find(
    ({ title }: { title: string }) => title === 'Upcoming rent',
  )
  const rescheduled = await mutate(request, 'expenses.update', {
    groupId,
    expenseId: upcoming.id,
    expenseFormValues: {
      ...expense(alice.id, bob.id, carol.id),
      title: upcoming.title,
      recurrenceRule: 'DAILY',
    },
  })
  expect(rescheduled.ok()).toBeTruthy()
  expect((await query(request, 'expenses.list', { groupId })).ok()).toBeTruthy()
  const settled = await exportedGroup(request, groupId)
  expect(settled.expenses).toHaveLength(3)
  expect(settled.expenses).toContainEqual(
    expect.objectContaining({
      title: upcoming.title,
      expenseDate: new Date(daysAgo(0)).toISOString(),
      paidFor: expect.arrayContaining([
        expect.objectContaining({ participantId: carol.id }),
      ]),
    }),
  )
})

test('an omitted former participant still counts toward the group size limit', async ({
  request,
}) => {
  const groupFormValues = {
    name: `E2E Full Group ${uniqueSuffix()}`,
    currency: '$',
    participants: Array.from({ length: 100 }, (_, index) => ({
      name: `Person ${index}`,
    })),
  }
  const result = await mutate(request, 'create', { groupFormValues })
  expect(result.ok()).toBeTruthy()
  const { groupId } = (await result.json()).result.data.json
  const { participants } = await exportedGroup(request, groupId)
  const [former, ...active] = participants
  expect(
    (await changeStatus(request, groupId, former.id, 'left')).ok(),
  ).toBeTruthy()
  const save = await mutate(request, 'update', {
    groupId,
    groupFormValues: {
      ...groupFormValues,
      participants: [...active, { name: 'New person' }],
    },
  })
  expect(save.status()).toBe(409)
  expect((await exportedGroup(request, groupId)).participants).toHaveLength(100)
})

test('CSV distinguishes a former participant from an active participant named with the same suffix', async ({
  request,
}) => {
  const { groupId, groupFormValues, alice, bob, carol } =
    await createGroup(request)
  const save = await mutate(request, 'update', {
    groupId,
    groupFormValues: {
      ...groupFormValues,
      participants: [alice, { ...bob, name: 'Carol (left)' }, carol],
    },
  })
  expect(save.ok()).toBeTruthy()
  expect(
    (
      await mutate(request, 'expenses.create', {
        groupId,
        expenseFormValues: expense(alice.id, bob.id, carol.id),
      })
    ).ok(),
  ).toBeTruthy()
  expect(
    (await changeStatus(request, groupId, carol.id, 'left')).ok(),
  ).toBeTruthy()
  const response = await request.get(`/groups/${groupId}/expenses/export/csv`)
  const [head] = (await response.text()).split('\n')
  expect(head).toContain('"Carol (left)"')
  expect(head).toContain('"Carol (left) (2)"')
})
