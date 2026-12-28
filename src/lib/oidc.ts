import { createHash } from 'node:crypto'
import { auth } from '@/lib/oidc-config'
import { prisma } from '@/lib/prisma'
import { cookies } from 'next/headers'
import * as oidc from 'openid-client'

export { auth }
export const browserCookie = auth?.secure
  ? '__Host-spliit-browser'
  : 'spliit-browser'
export const sessionCookie = auth?.secure
  ? '__Host-spliit-session'
  : 'spliit-session'

export function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

export async function accountId() {
  if (!auth) return null
  const store = await cookies()
  const token = store.get(sessionCookie)?.value
  const browser = store.get(browserCookie)?.value
  if (!token || !browser) return null
  const session = await prisma.oidcSession.findUnique({
    where: {
      id: digest(token),
      browserId: digest(browser),
      expires: { gt: new Date() },
      account: { issuer: process.env.OIDC_ISSUER },
    },
    select: { accountId: true },
  })
  return session?.accountId ?? null
}

export async function canAccess(groupId: string) {
  if (!auth) return true
  const id = await accountId()
  return (
    !!id &&
    !!(await prisma.groupAccess.findUnique({
      where: { groupId, members: { some: { id } } },
      select: { groupId: true },
    }))
  )
}

export async function provider() {
  if (!auth) throw new Error('OIDC disabled')
  const config = await oidc.discovery(
    auth.issuer,
    auth.clientId,
    {
      client_secret: auth.secret,
      id_token_signed_response_alg: 'RS256',
    },
    oidc.ClientSecretBasic(),
    { timeout: 10, execute: [oidc.enableNonRepudiationChecks] },
  )
  const metadata = config.serverMetadata()
  if (
    metadata.issuer !== process.env.OIDC_ISSUER ||
    !metadata.code_challenge_methods_supported?.includes('S256')
  )
    throw new Error('OIDC issuer or PKCE configuration mismatch')
  return config
}
