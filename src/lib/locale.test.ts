import getRequestConfig from '@/i18n/request'
import { cookies, headers } from 'next/headers'
import { getUserLocale } from './locale'

// This package is ESM-only, which Jest does not transform inside node_modules.
jest.mock('@formatjs/intl-localematcher', () => ({
  match: (languages: string[], _: unknown, defaultLocale: string) =>
    languages.includes('fr') ? 'fr-FR' : defaultLocale,
}))
jest.mock('next/headers', () => ({ cookies: jest.fn(), headers: jest.fn() }))
jest.mock('next-intl/server', () => ({
  getRequestConfig: (createConfig: unknown) => createConfig,
}))

function mockRequest(cookie?: string, acceptLanguage?: string) {
  const values = new Map(cookie === undefined ? [] : [['NEXT_LOCALE', cookie]])
  jest.mocked(cookies).mockResolvedValue({
    get: (name: string) =>
      values.has(name) ? { name, value: values.get(name) } : undefined,
  } as Awaited<ReturnType<typeof cookies>>)
  jest
    .mocked(headers)
    .mockResolvedValue(
      new Headers(acceptLanguage ? { 'accept-language': acceptLanguage } : {}),
    )
}

describe('getUserLocale', () => {
  it('prefers a supported cookie over the browser language', async () => {
    mockRequest('de-DE', 'fr')
    expect(await getUserLocale()).toBe('de-DE')
  })

  it.each(['de', 'de-de', 'xx', '', 'toString'])(
    'ignores the unsupported cookie value "%s"',
    async (cookie) => {
      mockRequest(cookie, 'fr')
      expect(await getUserLocale()).toBe('fr-FR')

      mockRequest(cookie)
      expect(await getUserLocale()).toBe('en-US')
    },
  )

  it('uses the browser language without a cookie', async () => {
    mockRequest(undefined, 'fr')
    expect(await getUserLocale()).toBe('fr-FR')
  })
})

describe('request config', () => {
  it('loads messages when the cookie is not a supported locale', async () => {
    mockRequest('de')
    const config = await getRequestConfig({
      requestLocale: Promise.resolve(undefined),
    })
    expect(config.locale).toBe('en-US')
    expect(config.messages).toHaveProperty('Homepage')
  })
})
