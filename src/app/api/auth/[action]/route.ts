import {
  accountId,
  auth,
  browserCookie,
  digest,
  provider,
  sessionCookie,
} from '@/lib/oidc'
import { prisma } from '@/lib/prisma'
import { NextRequest, NextResponse } from 'next/server'
import * as oidc from 'openid-client'

const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
}
const attemptLifetime = 300
const sessionLifetime = 86400
const invalid = () =>
  new NextResponse('Invalid sign-in request', { status: 400, headers })

function redirect(url: string | URL) {
  return NextResponse.redirect(url, { status: 303, headers })
}

function cookie(
  response: NextResponse,
  name: string,
  value: string,
  maxAge: number,
) {
  response.cookies.set(name, value, {
    httpOnly: true,
    secure: auth?.secure,
    sameSite: 'lax',
    path: '/',
    maxAge,
  })
}

export async function POST(request: NextRequest) {
  if (
    !auth ||
    request.headers.get('origin') !== auth.origin ||
    request.headers.get('host') !== new URL(auth.origin).host
  )
    return invalid()
  const previous = request.cookies.get(sessionCookie)?.value
  const browser = request.cookies.get(browserCookie)?.value
  const path = request.nextUrl.pathname
  if (path === '/api/auth/browser') {
    const response = new NextResponse(null, { status: 204, headers })
    const now = new Date()
    const current =
      browser &&
      (await prisma.oidcBrowser.findUnique({
        where: { id: digest(browser), expires: { gt: now } },
      }))
    const token = current && browser ? browser : oidc.randomState()
    const maxAge = sessionLifetime + attemptLifetime
    const expires = new Date(Date.now() + maxAge * 1000)
    if (current) {
      await prisma.oidcBrowser.update({
        where: { id: current.id },
        data: { expires },
      })
    } else {
      await prisma.oidcBrowser.deleteMany({ where: { expires: { lte: now } } })
      await prisma.oidcBrowser.create({ data: { id: digest(token), expires } })
    }
    cookie(response, browserCookie, token, maxAge)
    return response
  }
  if (path === '/api/auth/logout') {
    // Deleting the browser also revokes attempts and sessions through the FK.
    await prisma.oidcBrowser.deleteMany({
      where: {
        OR: [
          ...(browser ? [{ id: digest(browser) }] : []),
          ...(previous ? [{ session: { id: digest(previous) } }] : []),
        ],
      },
    })
    const response = redirect(auth.origin + '/groups')
    cookie(response, browserCookie, '', 0)
    cookie(response, sessionCookie, '', 0)
    return response
  }
  if (!browser) return invalid()
  if (path !== '/api/auth/login') return invalid()
  try {
    const form = await request.formData()
    const invite = form.get('invite')
    if (
      invite !== null &&
      (typeof invite !== 'string' || !/^[\w-]{21}$/.test(invite))
    )
      return invalid()
    const id = await accountId()
    if (previous !== undefined && !id) return invalid()
    if (id && previous && invite) {
      const access = await prisma.$transaction(async (tx) => {
        // Serialize the membership write with session revocation.
        const session = await tx.oidcSession.update({
          where: {
            id: digest(previous),
            expires: { gt: new Date() },
            accountId: id,
          },
          data: { accountId: id },
          select: { accountId: true },
        })
        return tx.groupAccess.update({
          where: { invite },
          data: { members: { connect: { id: session.accountId } } },
          select: { groupId: true },
        })
      })
      return redirect(auth.origin + '/groups/' + access.groupId)
    }
    if (id) return redirect(auth.origin + '/groups')
    const config = await provider()
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    const browserId = digest(browser)
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: auth.callback,
      scope: 'openid',
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    })
    // Serialize starts with callbacks and logout. Only the last pending
    // attempt can finish, and a committed session cannot be replaced by
    // a second callback while its Set-Cookie response is in transit.
    await prisma.$transaction(async (tx) => {
      const now = new Date()
      await tx.oidcBrowser.update({
        where: { id: browserId, expires: { gt: now } },
        data: {
          expires: new Date(
            Date.now() + (sessionLifetime + attemptLifetime) * 1000,
          ),
        },
      })
      const session = await tx.oidcSession.findUnique({
        where: { browserId },
      })
      if (session && session.expires > now) throw new Error('Already signed in')
      await tx.oidcAttempt.deleteMany({ where: { browserId } })
      await tx.oidcAttempt.create({
        data: {
          state,
          nonce,
          verifier,
          browserId,
          invite,
          expires: new Date(Date.now() + attemptLifetime * 1000),
        },
      })
    })
    return redirect(url)
  } catch {
    return invalid()
  }
}

export async function GET(request: NextRequest) {
  if (
    !auth ||
    request.nextUrl.pathname !== '/api/auth/callback' ||
    request.headers.get('host') !== new URL(auth.origin).host
  )
    return invalid()
  const { preassigned } = auth
  const params = request.nextUrl.searchParams
  const state = params.get('state')
  if (
    !state ||
    !/^[\w-]{43}$/.test(state) ||
    [...params.keys()].some((key) => params.getAll(key).length !== 1)
  )
    return invalid()
  const browser = request.cookies.get(browserCookie)?.value
  if (!browser) return invalid()
  let response = invalid()
  try {
    // Claim once before exchanging the code. Keep the row until the session
    // transaction so logout can still cancel a callback in flight.
    const attempt = await prisma.oidcAttempt.update({
      where: {
        state,
        browserId: digest(browser),
        expires: { gt: new Date() },
        claimed: false,
      },
      data: { claimed: true },
    })
    if (params.has('error') || !params.get('code')) return response
    const config = await provider()
    const callback = new URL(auth.callback)
    callback.search = request.nextUrl.search
    const tokens = await oidc.authorizationCodeGrant(config, callback, {
      expectedState: state,
      expectedNonce: attempt.nonce,
      pkceCodeVerifier: attempt.verifier,
    })
    const claims = tokens.claims()
    if (
      !claims?.sub ||
      (Array.isArray(claims.aud)
        ? claims.aud.length !== 1 || claims.aud[0] !== auth.clientId
        : claims.aud !== auth.clientId) ||
      claims.iat > Date.now() / 1000 + 30 ||
      (claims.azp !== undefined && claims.azp !== auth.clientId)
    )
      return response
    const token = oidc.randomState()
    const groupId = await prisma.$transaction(async (tx) => {
      // Lock the parent before consuming the attempt. Logout and concurrent
      // callbacks serialize here, even if a login response is still in flight.
      const family = await tx.oidcBrowser.update({
        where: { id: attempt.browserId, expires: { gt: new Date() } },
        data: { expires: new Date(Date.now() + sessionLifetime * 1000) },
      })
      await tx.oidcAttempt.delete({
        where: { state, expires: { gt: new Date() } },
      })
      const identity = { issuer: claims.iss, subject: claims.sub }
      const where = { issuer_subject: identity }
      const account = preassigned
        ? await tx.oidcAccount.findUniqueOrThrow({ where })
        : await tx.oidcAccount.upsert({
            where,
            create: identity,
            update: { subject: claims.sub },
          })
      await tx.oidcSession.deleteMany({ where: { browserId: family.id } })
      await tx.oidcSession.create({
        data: {
          id: digest(token),
          browserId: family.id,
          accountId: account.id,
          expires: new Date(Date.now() + sessionLifetime * 1000),
        },
      })
      if (!attempt.invite) return null
      const access = await tx.groupAccess.update({
        where: { invite: attempt.invite },
        data: { members: { connect: { id: account.id } } },
        select: { groupId: true },
      })
      return access.groupId
    })
    response = redirect(
      auth.origin + (groupId ? '/groups/' + groupId : '/groups'),
    )
    cookie(response, sessionCookie, token, sessionLifetime)
    return response
  } catch {
    return response
  }
}
