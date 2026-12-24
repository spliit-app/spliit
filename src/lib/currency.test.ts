import type { Locale } from '@/i18n/request'
import {
  defaultCurrencyList,
  getCurrency,
  supportedCurrencyCodes,
} from './currency'
import currencyData from './currency-data.json'
import { formatCurrency } from './utils'

describe('MRU currency support', () => {
  it('includes MRU in supportedCurrencyCodes', () => {
    expect(supportedCurrencyCodes).toContain('MRU')
  })

  it('returns MRU metadata for en-US', () => {
    expect(getCurrency('MRU', 'en-US')).toEqual({
      name: 'Mauritanian Ouguiya',
      symbol_native: 'أ.م.',
      symbol: 'UM',
      code: 'MRU',
      name_plural: 'Mauritanian ouguiyas',
      rounding: 0,
      decimal_digits: 2,
    })
  })

  it('includes a localized MRU entry in every locale', () => {
    const dataLocales = Object.keys(currencyData) as Locale[]
    expect(dataLocales.length).toBeGreaterThan(0)
    for (const locale of dataLocales) {
      const entry = defaultCurrencyList(locale).find((c) => c.code === 'MRU')
      expect(entry).toBeDefined()
      expect(entry?.code).toBe('MRU')
      expect(entry?.name.trim().length).toBeGreaterThan(0)
    }
  })

  it('formats MRU amounts with two decimal digits', () => {
    const formatted = formatCurrency(getCurrency('MRU', 'en-US'), 1234, 'en-US')
    expect(formatted).toContain('12.34')
    expect(formatted).toContain('MRU')
  })
})
