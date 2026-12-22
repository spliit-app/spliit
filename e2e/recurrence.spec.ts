import {
  addExpense,
  createGroup,
  daysAgo,
  expectBalance,
  expenseCard,
  EXPENSES_URL,
  openExpense,
  openTab,
  uniqueSuffix,
} from './app'
import { expect, test } from './fixtures'
import { fieldByLabel, selectRadixOption } from './ui'

const PARTICIPANTS = ['Alice', 'Bob']

test('round-trips a recurrence rule through the form', async ({ page }) => {
  const groupId = await createGroup(page, {
    name: `E2E Recurrence ${uniqueSuffix()}`,
    participants: PARTICIPANTS,
  })

  await addExpense(page, groupId, {
    title: 'Netflix',
    amount: '20',
    paidBy: 'Alice',
    recurrence: 'Monthly',
  })

  await openExpense(page, 'Netflix')
  const field = fieldByLabel(page, 'Expense Recurrence').getByRole('combobox')
  await expect(field).toContainText('Monthly')

  // Turning a recurring expense back off is a distinct branch in
  // src/lib/api.ts, so assert the transition persists.
  await selectRadixOption(page, field, 'None')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForURL(EXPENSES_URL, { timeout: 30_000 })

  await openExpense(page, 'Netflix')
  await expect(
    fieldByLabel(page, 'Expense Recurrence').getByRole('combobox'),
  ).toContainText('None')
})

test('materialises past occurrences of a daily expense', async ({ page }) => {
  const groupId = await createGroup(page, {
    name: `E2E Daily ${uniqueSuffix()}`,
    participants: PARTICIPANTS,
  })

  // getGroupExpenses() calls createRecurringExpenses() on every read, which
  // fills in every occurrence whose date has already passed. Backdating by
  // three days should therefore yield the original plus one per elapsed day.
  await addExpense(page, groupId, {
    title: 'Coffee',
    amount: '5',
    paidBy: 'Alice',
    recurrence: 'Daily',
    date: daysAgo(3),
  })

  await page.goto(`/groups/${groupId}/expenses`)

  // Asserted as a floor rather than an exact count: the backfill depends on
  // the wall clock, and a run spanning midnight UTC would produce one more.
  await expect
    .poll(async () => await expenseCard(page, 'Coffee').count(), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(4)
})

test('repeats every N periods and stops at the end date', async ({ page }) => {
  const groupId = await createGroup(page, {
    name: `E2E Interval ${uniqueSuffix()}`,
    participants: PARTICIPANTS,
  })

  // Every 2 days from 6 days ago falls on -6, -4, -2 and today; ending 3 days
  // ago keeps only the first two.
  await addExpense(page, groupId, {
    title: 'Gym',
    amount: '30',
    paidBy: 'Alice',
    recurrence: 'Daily',
    recurrenceInterval: '2',
    recurrenceEndDate: daysAgo(3),
    date: daysAgo(6),
  })

  await page.goto(`/groups/${groupId}/expenses`)
  await expect(expenseCard(page, 'Gym').first()).toBeVisible({
    timeout: 20_000,
  })
  await page.reload()
  await expect(expenseCard(page, 'Gym')).toHaveCount(2)
})

test('prorates a participant who leaves mid-period', async ({ page }) => {
  const groupId = await createGroup(page, {
    name: `E2E Prorate ${uniqueSuffix()}`,
    participants: PARTICIPANTS,
  })

  // A 10-day billing period from today; Bob is active for its first 5 days,
  // so he owes 5 of 15 day-shares of 30.
  await addExpense(page, groupId, {
    title: 'Streaming',
    amount: '30',
    paidBy: 'Alice',
    recurrence: 'Daily',
    recurrenceInterval: '10',
    activeUntil: { Bob: daysAgo(-4) },
  })

  await openTab(page, 'Balances')
  await expectBalance(page, 'Alice', 10)
  await expectBalance(page, 'Bob', -10)

  await openTab(page, 'Expenses')
  await openExpense(page, 'Streaming')
  await expect(
    page.locator('[data-id]').filter({ hasText: 'Bob' }).getByLabel('until'),
  ).toHaveValue(daysAgo(-4))
})
