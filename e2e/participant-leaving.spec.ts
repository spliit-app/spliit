import {
  addExpense,
  balanceRow,
  createGroup,
  expectBalance,
  expenseCard,
  EXPENSES_URL,
  openExpense,
  openTab,
  paidForRow,
  reimbursementRow,
  uniqueSuffix,
} from './app'
import { expect, test } from './fixtures'
import { fillStable, money, selectRadixOption } from './ui'

test('a former participant can settle their preserved balance', async ({
  page,
}) => {
  const groupId = await createGroup(page, {
    name: `E2E Leaving ${uniqueSuffix()}`,
    participants: ['Alice', 'Bob', 'Carol'],
  })
  await addExpense(page, groupId, {
    title: 'Shared dinner',
    amount: '90',
    paidBy: 'Alice',
  })
  await openTab(page, 'Balances')
  await expectBalance(page, 'Carol', -30)

  await openTab(page, 'Settings')
  const carol = page.locator('li').filter({
    has: page.locator('input[name="participants.2.name"]'),
  })
  await carol.getByRole('button', { name: 'Mark as left' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(money(-30))
  await dialog.getByRole('button', { name: 'Mark as left' }).click()
  await expect(
    carol.getByRole('button', { name: 'Make active again' }),
  ).toBeVisible()

  await page.goto(`/groups/${groupId}/expenses/create`)
  await expect(paidForRow(page, 'Alice').getByRole('checkbox')).toBeChecked()
  await expect(paidForRow(page, 'Bob').getByRole('checkbox')).toBeChecked()
  await expect(paidForRow(page, 'Carol')).toHaveCount(0)
  await page.getByRole('button', { name: 'Select none' }).click()
  await page.getByRole('button', { name: 'Select all' }).click()
  await expect(paidForRow(page, 'Bob').getByRole('checkbox')).toBeChecked()
  await expect(paidForRow(page, 'Carol')).toHaveCount(0)
  await page.getByTestId('paid-by').click()
  await expect(page.getByRole('option', { name: 'Alice' })).toBeVisible()
  await expect(page.getByRole('option', { name: /Carol/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.goto(`/groups/${groupId}/expenses`)
  const dinner = expenseCard(page, 'Shared dinner')
  await expect(dinner).toContainText('Carol (left)')
  await expect(dinner).toContainText(money(90))
  await openTab(page, 'Balances')
  await expectBalance(page, 'Carol', -30)

  await reimbursementRow(page, 'Carol', 'Alice')
    .getByRole('link', { name: 'Mark as paid' })
    .click()
  await expect(page.getByTestId('paid-by')).toContainText('Carol')
  await expect(paidForRow(page, 'Alice').getByRole('checkbox')).toBeChecked()
  await expect(page.locator('input[name="amount"]')).toHaveValue(/^30/)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.waitForURL(EXPENSES_URL)
  await expect(expenseCard(page, 'Reimbursement')).toContainText(money(30))
  await openTab(page, 'Balances')
  await expect(balanceRow(page, 'Carol')).toHaveCount(0)
  await expectBalance(page, 'Alice', 30)
})

test('history keeps former participants and settings can reactivate them', async ({
  page,
}) => {
  const groupId = await createGroup(page, {
    name: `E2E History ${uniqueSuffix()}`,
    participants: ['Alice', 'Bob', 'Carol', 'Dana', 'Evan'],
  })
  await addExpense(page, groupId, {
    title: 'Original rent',
    amount: '100',
    paidBy: 'Carol',
    recurrence: 'Monthly',
  })
  await openTab(page, 'Settings')
  const carol = page
    .locator('li')
    .filter({ has: page.locator('input[value="Carol"]') })
  await carol.getByRole('button', { name: 'Mark as left' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Original rent will stop repeating.')
  await dialog.getByRole('button', { name: 'Mark as left' }).click()
  await expect(carol.getByText('Left', { exact: true })).toBeVisible()

  await addExpense(page, groupId, {
    title: 'Utilities',
    amount: '40',
    paidBy: 'Alice',
  })
  await expect(expenseCard(page, 'Utilities')).toContainText('everyone')
  await expect(expenseCard(page, 'Original rent')).toContainText('Carol (left)')
  await expect(expenseCard(page, 'Original rent')).not.toContainText('everyone')
  await openExpense(page, 'Original rent')
  await expect(page.getByTestId('paid-by')).toContainText('Carol (left)')
  await expect(paidForRow(page, 'Carol').getByRole('checkbox')).toBeChecked()
  await fillStable(
    page.locator('textarea[name="notes"]'),
    'Rent before Carol moved',
  )
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForURL(EXPENSES_URL)
  await openExpense(page, 'Original rent')
  const formerShare = paidForRow(page, 'Carol').getByRole('checkbox')
  await expect(formerShare).toBeChecked()
  await formerShare.click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForURL(EXPENSES_URL)
  await openExpense(page, 'Utilities')
  await expect(paidForRow(page, 'Carol')).toHaveCount(0)

  await openTab(page, 'Stats')
  await expect(page.getByRole('row', { name: /Carol \(left\)/ })).toContainText(
    money(100),
  )
  await openTab(page, 'Activity')
  await expect(page.getByText('Carol was marked as left')).toBeVisible()
  const csv = await page.request.get(`/groups/${groupId}/expenses/export/csv`)
  expect(await csv.text()).toContain('"Carol (left)"')
  const json = await page.request.get(`/groups/${groupId}/expenses/export/json`)
  const before = await json.json()
  expect(before.participants).toContainEqual(
    expect.objectContaining({
      name: 'Carol',
      leftAt: expect.any(String),
    }),
  )
  const formerId = before.participants.find(
    ({ name }: { name: string }) => name === 'Carol',
  ).id
  const historical = before.expenses.find(
    ({ title }: { title: string }) => title === 'Original rent',
  )
  expect(historical.paidById).toBe(formerId)
  expect(historical.paidFor).not.toContainEqual(
    expect.objectContaining({ participantId: formerId }),
  )

  await openTab(page, 'Settings')
  await carol.getByRole('button', { name: 'Make active again' }).click()
  await expect(
    carol.getByRole('button', { name: 'Mark as left' }),
  ).toBeVisible()
  await openTab(page, 'Activity')
  await expect(page.getByText('Carol is active again')).toBeVisible()
  await page.goto(`/groups/${groupId}/expenses/create`)
  await expect(paidForRow(page, 'Carol').getByRole('checkbox')).toBeChecked()
  const reactivated = await page.request.get(
    `/groups/${groupId}/expenses/export/json`,
  )
  expect((await reactivated.json()).expenses).toEqual(before.expenses)
})

test('a remembered former participant is prompted again and can still reimburse manually', async ({
  page,
}) => {
  const groupId = await createGroup(page, {
    name: `E2E Remembered ${uniqueSuffix()}`,
    participants: ['Alice', 'Bob', 'Carol'],
  })
  const response = await page.request.get(
    `/groups/${groupId}/expenses/export/json`,
  )
  const { participants } = await response.json()
  const carolId = participants.find(
    ({ name }: { name: string }) => name === 'Carol',
  ).id
  await openTab(page, 'Settings')
  const carol = page
    .locator('li')
    .filter({ has: page.locator('input[value="Carol"]') })
  await carol.getByRole('button', { name: 'Mark as left' }).click()
  const leave = page.getByRole('dialog', { name: 'Mark Carol as left?' })
  await leave.getByRole('button', { name: 'Mark as left' }).click()
  await expect(carol.getByText('Left', { exact: true })).toBeVisible()

  await page.evaluate(
    ({ groupId, carolId }) => {
      localStorage.setItem(`${groupId}-activeUser`, carolId)
      localStorage.setItem(
        `${groupId}-defaultSplittingOptions`,
        JSON.stringify({
          splitMode: 'EVENLY',
          paidFor: [{ participant: carolId, shares: 100 }],
        }),
      )
    },
    { groupId, carolId },
  )
  await page.goto(`/groups/${groupId}/expenses`)
  const picker = page.getByRole('dialog', { name: 'Who are you?' })
  await expect(picker).toBeVisible()
  await expect(picker.getByRole('radio', { name: 'Carol' })).toHaveCount(0)
  await picker.getByRole('radio', { name: 'Alice' }).click()
  await picker.getByRole('button', { name: 'Save changes' }).click()

  await page.goto(`/groups/${groupId}/expenses/create`)
  await expect(page.getByTestId('paid-by')).toContainText('Alice')
  await expect(paidForRow(page, 'Carol')).toHaveCount(0)
  await fillStable(page.locator('input[name="title"]'), 'Manual reimbursement')
  await fillStable(page.locator('input[name="amount"]'), '5')
  await page.getByRole('checkbox', { name: 'This is a reimbursement' }).click()
  await selectRadixOption(page, page.getByTestId('paid-by'), 'Carol (left)')
  await expect(paidForRow(page, 'Carol')).toBeVisible()
  await paidForRow(page, 'Bob').getByRole('checkbox').click()
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.waitForURL(EXPENSES_URL)
  await expect(expenseCard(page, 'Manual reimbursement')).toContainText(
    'Carol (left)',
  )

  await openTab(page, 'Settings')
  const bob = page
    .locator('li')
    .filter({ has: page.locator('input[value="Bob"]') })
  await bob.getByRole('button', { name: 'Mark as left' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Mark as left' })
    .click()
  await expect(bob.getByText('Left', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Mark as left' })).toHaveCount(
    0,
  )
})
