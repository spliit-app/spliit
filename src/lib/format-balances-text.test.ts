import { Balances, Reimbursement } from './balances'
import { Currency } from './currency'
import {
  BalancesTextLabels,
  formatBalancesAsText,
} from './format-balances-text'

const usdCurrency: Currency = {
  name: 'US Dollar',
  symbol_native: '$',
  symbol: '$',
  code: 'USD',
  name_plural: 'US dollars',
  rounding: 0,
  decimal_digits: 2,
}

const jpyCurrency: Currency = {
  name: 'Japanese Yen',
  symbol_native: '¥',
  symbol: '¥',
  code: 'JPY',
  name_plural: 'Japanese yen',
  rounding: 0,
  decimal_digits: 0,
}

const customCurrency: Currency = {
  name: 'Custom',
  symbol_native: 'CUR',
  symbol: 'CUR',
  code: '',
  name_plural: '',
  rounding: 0,
  decimal_digits: 2,
}

const defaultLabels: BalancesTextLabels = {
  balancesHeading: 'Balances',
  reimbursementsHeading: 'Suggested reimbursements',
  noReimbursements: 'No reimbursement needed.',
  owesLine: (from, to, amount) => `${from} owes ${to} ${amount}`,
}

describe('formatBalancesAsText', () => {
  it('formats balances and suggested reimbursements as plain text', () => {
    const participants = [
      { id: 'alice', name: 'Alice' },
      { id: 'bob', name: 'Bob' },
      { id: 'carol', name: 'Carol' },
    ]
    const balances: Balances = {
      alice: { paid: 5000, paidFor: 2500, total: 2500 },
      bob: { paid: 1000, paidFor: 2500, total: -1500 },
      carol: { paid: 1500, paidFor: 2500, total: -1000 },
    }
    const reimbursements: Reimbursement[] = [
      { from: 'bob', to: 'alice', amount: 1500 },
      { from: 'carol', to: 'alice', amount: 1000 },
    ]

    expect(
      formatBalancesAsText({
        groupName: 'Weekend Trip',
        balances,
        reimbursements,
        participants,
        currency: usdCurrency,
        locale: 'en-US',
        labels: defaultLabels,
      }),
    ).toBe(
      [
        'Weekend Trip',
        '',
        'Balances',
        '- Alice: +$25.00',
        '- Bob: -$15.00',
        '- Carol: -$10.00',
        '',
        'Suggested reimbursements',
        '- Bob owes Alice $15.00',
        '- Carol owes Alice $10.00',
      ].join('\n'),
    )
  })

  it('shows the no-reimbursements message when settled', () => {
    const participants = [
      { id: 'alice', name: 'Alice' },
      { id: 'bob', name: 'Bob' },
    ]
    const balances: Balances = {
      alice: { paid: 1000, paidFor: 1000, total: 0 },
      bob: { paid: 1000, paidFor: 1000, total: -0 },
    }

    expect(
      formatBalancesAsText({
        groupName: 'Flatshare',
        balances,
        reimbursements: [],
        participants,
        currency: usdCurrency,
        locale: 'en-US',
        labels: defaultLabels,
      }),
    ).toBe(
      [
        'Flatshare',
        '',
        'Balances',
        '- Alice: $0.00',
        '- Bob: $0.00',
        '',
        'Suggested reimbursements',
        'No reimbursement needed.',
      ].join('\n'),
    )
  })

  it('defaults missing participant balances to zero and falls back to id for unknown reimbursement participants', () => {
    const participants = [{ id: 'alice', name: 'Alice' }]
    const reimbursements: Reimbursement[] = [
      { from: 'former-member', to: 'alice', amount: 1250 },
    ]

    expect(
      formatBalancesAsText({
        groupName: 'Dinner',
        balances: {},
        reimbursements,
        participants,
        currency: usdCurrency,
        locale: 'en-US',
        labels: defaultLabels,
      }),
    ).toBe(
      [
        'Dinner',
        '',
        'Balances',
        '- Alice: $0.00',
        '',
        'Suggested reimbursements',
        '- former-member owes Alice $12.50',
      ].join('\n'),
    )
  })

  it('handles empty participants list without throwing', () => {
    expect(
      formatBalancesAsText({
        groupName: 'New Group',
        balances: {},
        reimbursements: [],
        participants: [],
        currency: usdCurrency,
        locale: 'en-US',
        labels: defaultLabels,
      }),
    ).toBe(
      [
        'New Group',
        '',
        'Balances',
        '',
        'Suggested reimbursements',
        'No reimbursement needed.',
      ].join('\n'),
    )
  })

  it('formats custom and zero-decimal currencies using the given locale', () => {
    const participants = [
      { id: 'alice', name: 'Alice' },
      { id: 'bob', name: 'Bob' },
    ]
    const balances: Balances = {
      alice: { paid: 1000, paidFor: 500, total: 500 },
      bob: { paid: 0, paidFor: 500, total: -500 },
    }
    const reimbursements: Reimbursement[] = [
      { from: 'bob', to: 'alice', amount: 500 },
    ]

    const customOutput = formatBalancesAsText({
      groupName: 'Custom',
      balances,
      reimbursements,
      participants,
      currency: customCurrency,
      locale: 'de-DE',
      labels: defaultLabels,
    })
    expect(customOutput).toContain('- Alice: +5,00\xa0CUR')
    expect(customOutput).toContain('- Bob: -5,00\xa0CUR')
    expect(customOutput).toContain('- Bob owes Alice 5,00\xa0CUR')

    const jpyOutput = formatBalancesAsText({
      groupName: 'Tokyo',
      balances,
      reimbursements,
      participants,
      currency: jpyCurrency,
      locale: 'en-US',
      labels: defaultLabels,
    })
    expect(jpyOutput).toContain('- Alice: +¥500')
    expect(jpyOutput).toContain('- Bob: -¥500')
    expect(jpyOutput).toContain('- Bob owes Alice ¥500')
  })
})
