'use server'

import { defaultLocale, Locale, Locales, locales } from '@/i18n/request'
import { match } from '@formatjs/intl-localematcher'
import Negotiator from 'negotiator'
import { cookies, headers } from 'next/headers'

const COOKIE_NAME = 'NEXT_LOCALE'

function getAcceptLanguageLocale(requestHeaders: Headers, locales: Locales) {
  let locale
  const languages = new Negotiator({
    headers: {
      'accept-language': requestHeaders.get('accept-language') || undefined,
    },
  }).languages()
  try {
    locale = match(languages, locales, defaultLocale)
  } catch (e) {
    // invalid language - fallback to default
    locale = defaultLocale
  }
  return locale
}

export async function getUserLocale() {
  let locale

  // Prio 1: use existing cookie, if it holds a supported locale. Another app on
  // the same domain can set a cookie with this name to any other value.
  const cookieLocale = (await cookies()).get(COOKIE_NAME)?.value
  locale = locales.find((supported) => supported === cookieLocale)

  // Prio 2: use `accept-language` header
  // Prio 3: use default locale
  if (!locale) {
    locale = getAcceptLanguageLocale(await headers(), locales)
  }

  return locale
}

export async function setUserLocale(locale: Locale) {
  ;(await cookies()).set(COOKIE_NAME, locale)
}
