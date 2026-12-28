import { spawnSync } from 'node:child_process'
import { APIRequestContext } from '@playwright/test'
import { Client, escapeIdentifier, escapeLiteral } from 'pg'
import { createGroup, uniqueSuffix } from './app'
import { expect, test } from './fixtures'

test.skip(!process.env.E2E_OIDC, 'Requires a dedicated OIDC instance')
const origin = process.env.E2E_BASE_URL ?? 'http://localhost:3000'
const options = { headers: { origin }, maxRedirects: 0 }

async function bind(request: APIRequestContext) {
  expect((await request.post('/api/auth/browser', options)).status()).toBe(204)
}

async function login(
  request: APIRequestContext,
  user: string,
  invite?: string,
  tamper?: 'nonce' | 'code_challenge',
  providerRequest = request,
) {
  if (
    !(await request.storageState()).cookies.some((c) =>
      c.name.endsWith('spliit-browser'),
    )
  )
    await bind(request)
  const start = await request.post('/api/auth/login', {
    ...options,
    form: invite ? { invite } : {},
  })
  expect(start.status()).toBe(303)
  const authorize = new URL(start.headers().location)
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
  expect(authorize.searchParams.get('response_type')).toBe('code')
  expect(authorize.searchParams.get('scope')).toBe('openid')
  for (const key of ['state', 'nonce', 'code_challenge'])
    expect(!!authorize.searchParams.get(key)).toBe(true)
  if (tamper) authorize.searchParams.set(tamper, 'x'.repeat(43))
  const interaction = await providerRequest.get(authorize.href)
  expect(interaction.status()).toBe(200)
  let response = await providerRequest.post(interaction.url(), {
    form: { user },
    maxRedirects: 0,
  })
  for (let i = 0; i < 10; i++) {
    const target = new URL(response.headers().location, response.url())
    if (target.origin === origin) return target
    response = await providerRequest.get(target.href, { maxRedirects: 0 })
    if (response.status() === 200)
      throw new Error('Unexpected provider interaction')
  }
  throw new Error('Too many redirects')
}

function group(request: APIRequestContext, groupId: string) {
  return request.get('/api/trpc/groups.get', {
    params: { input: JSON.stringify({ json: { groupId } }) },
  })
}

test('operators can assign legacy groups before opening restricted sign-in', async ({
  playwright,
  request,
}) => {
  const legacyOrigin = process.env.E2E_OIDC_LEGACY_URL
  test.skip(!legacyOrigin, 'Requires an account-free app sharing the test DB')
  const legacy = await playwright.request.newContext({ baseURL: legacyOrigin })
  const other = await playwright.request.newContext({ baseURL: origin })
  const suffix = uniqueSuffix()
  const member = 'legacy-member-' + suffix
  const guest = 'legacy-guest-' + suffix
  const unassigned = 'legacy-unassigned-' + suffix
  const finish = async (
    client: APIRequestContext,
    subject: string,
    invite?: string,
  ) => {
    // Keep the app's browser binding while starting a fresh IdP session.
    const provider = await playwright.request.newContext()
    try {
      const callback = await login(client, subject, invite, undefined, provider)
      return client.get(callback.href, options)
    } finally {
      await provider.dispose()
    }
  }
  try {
    const createLegacyGroup = async (name: string) => {
      const response = await legacy.post('/api/trpc/groups.create', {
        data: {
          json: {
            groupFormValues: {
              name,
              currency: '$',
              participants: [{ name: 'Participant' }],
            },
          },
        },
      })
      expect(response.status()).toBe(200)
      const result = (await response.json()).result.data.json
      expect(result.accountMode).toBe(false)
      return result.groupId as string
    }
    const groupId = await createLegacyGroup('Legacy group')
    const otherGroup = await createLegacyGroup('Other legacy group')
    const before = (await (await group(legacy, groupId)).json()).result.data
      .json.group
    const denied = await finish(request, member)
    expect(denied.status()).toBe(400)
    expect(denied.headers()['set-cookie']).toBeUndefined()

    const manifest = {
      issuer: process.env.OIDC_ISSUER,
      groups: [
        { groupId, subjects: [member] },
        { groupId: otherGroup, subjects: [guest] },
      ],
    }
    const assign = (input: unknown, apply = false) =>
      spawnSync(
        'npm',
        ['run', '--silent', 'oidc:assign', ...(apply ? ['--', '--apply'] : [])],
        {
          input: JSON.stringify(input),
          encoding: 'utf8',
        },
      )
    const preview = assign(manifest)
    expect(preview.status, preview.stderr).toBe(0)
    expect(JSON.parse(preview.stdout)).toMatchObject({
      createAccounts: [member, guest],
    })
    expect((await finish(request, member)).status()).toBe(400)
    expect(
      assign({ ...manifest, issuer: 'https://other.example.org' }, true).status,
    ).toBe(1)
    expect(
      assign(
        {
          ...manifest,
          groups: [
            ...manifest.groups,
            { groupId: 'missing', subjects: [member] },
          ],
        },
        true,
      ).status,
    ).toBe(1)
    expect((await finish(request, member)).status()).toBe(400)

    // Force PostgreSQL to reject the second group write after the first one.
    const db = new Client({ connectionString: process.env.POSTGRES_PRISMA_URL })
    const constraint = escapeIdentifier('reject_legacy_group_' + suffix)
    await db.connect()
    try {
      await db.query(
        `ALTER TABLE "GroupAccess" ADD CONSTRAINT ${constraint}
         CHECK ("groupId" <> ${escapeLiteral(otherGroup)}) NOT VALID`,
      )
      try {
        expect(assign(manifest, true).status).toBe(1)
        const afterFailure = assign(manifest)
        expect(afterFailure.status, afterFailure.stderr).toBe(0)
        expect(JSON.parse(afterFailure.stdout)).toEqual(
          JSON.parse(preview.stdout),
        )
        expect((await finish(request, member)).status()).toBe(400)
      } finally {
        await db.query(
          `ALTER TABLE "GroupAccess" DROP CONSTRAINT ${constraint}`,
        )
      }
    } finally {
      await db.end()
    }

    const applied = assign(manifest, true)
    expect(applied.status, applied.stderr).toBe(0)
    expect((await finish(request, member)).status()).toBe(303)
    const read = async () => {
      const response = await group(request, groupId)
      expect(response.status()).toBe(200)
      return (await response.json()).result.data.json
    }
    const migrated = await read()
    expect(migrated.group).toEqual(before)
    expect(migrated.invite).toMatch(/^[\w-]{21}$/)
    expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
    expect((await finish(request, member)).status()).toBe(303)

    const repeated = assign(manifest, true)
    expect(repeated.status, repeated.stderr).toBe(0)
    expect(JSON.parse(repeated.stdout)).toMatchObject({
      createAccounts: [],
      groups: [],
    })
    expect(await read()).toEqual(migrated)

    expect((await finish(other, unassigned, migrated.invite)).status()).toBe(
      400,
    )
    expect((await group(other, groupId)).status()).toBe(401)
    expect((await finish(other, unassigned)).status()).toBe(400)
    const unassignedPreview = assign({
      issuer: manifest.issuer,
      groups: [{ groupId, subjects: [unassigned] }],
    })
    expect(unassignedPreview.status, unassignedPreview.stderr).toBe(0)
    expect(JSON.parse(unassignedPreview.stdout)).toMatchObject({
      createAccounts: [unassigned],
    })
    expect((await finish(other, guest)).status()).toBe(303)
    expect((await group(other, groupId)).status()).toBe(403)
    const invited = await other.post('/api/auth/login', {
      ...options,
      form: { invite: migrated.invite },
    })
    expect(invited.status()).toBe(303)
    expect((await group(other, groupId)).status()).toBe(200)
  } finally {
    await legacy.dispose()
    await other.dispose()
  }
})

test('members can share a group and redeem the link after signing in', async ({
  page,
  browser,
}) => {
  await page.goto('/groups')
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  const callback = await login(page.request, 'alice')
  expect((await page.request.get(callback.href, options)).status()).toBe(303)
  const name = 'Shared ' + uniqueSuffix()
  const groupId = await createGroup(page, {
    name,
    participants: ['Alice', 'Bob'],
  })
  await page.getByTitle('Share', { exact: true }).click()
  const invitation = await page.locator('input[readonly]').inputValue()
  expect(new URL(invitation).pathname).toBe('/join')
  const other = await browser.newContext({
    baseURL: origin,
    locale: 'en-US',
    viewport: page.viewportSize(),
  })
  const guest = await other.newPage()
  const loginUrl = await login(guest.request, 'bob')
  expect((await guest.request.get(loginUrl.href, options)).status()).toBe(303)
  await guest.goto('/groups/' + groupId + '/expenses')
  await expect(guest.getByText(name)).toHaveCount(0)
  await guest.goto(invitation)
  const join = guest.getByRole('button', { name: 'Join group' })
  await expect(join).toBeEnabled()
  await guest.goto('/join#invalid')
  await expect(join).toBeDisabled()
  await guest.goto(invitation)
  await join.click()
  await guest.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(guest.getByRole('heading', { name, exact: true })).toBeVisible()
  await guest.getByRole('button', { name: 'Sign out' }).click()
  await expect(guest.getByRole('button', { name: 'Sign in' })).toBeVisible()
  expect((await group(guest.request, groupId)).status()).toBe(401)
  await other.close()
})

test('two first visits share a browser binding before authorization', async ({
  page,
  context,
}) => {
  const second = await context.newPage()
  await Promise.all([
    page.goto('/groups'),
    second.goto('/groups/unknown/expenses'),
  ])
  // Follow the actual form submission up to the provider redirect.
  await context.route('**/api/auth/login', async (route) => {
    const response = await route.fetch({ maxRedirects: 0 })
    await route.fulfill({
      status: 200,
      body: response.headers().location ?? String(response.status()),
    })
  })
  const starts = await Promise.all(
    [page, second].map(async (tab) => {
      const binding = tab.waitForResponse('**/api/auth/browser')
      const sent = tab.waitForResponse('**/api/auth/login')
      await tab.getByRole('button', { name: 'Sign in' }).click()
      const response = await binding
      expect(response.status()).toBe(204)
      expect(
        new URL(await (await sent).text()).searchParams.get(
          'code_challenge_method',
        ),
      ).toBe('S256')
      return (await response.headerValue('set-cookie'))?.split(';')[0]
    }),
  )
  expect(starts[0]).toContain('spliit-browser=')
  expect(starts[1]).toBe(starts[0])
})

async function holdLock(other: import('@playwright/test').Page) {
  await other.evaluate(() => {
    void navigator.locks.request(
      'spliit-oidc',
      () =>
        new Promise<void>((resolve) =>
          window.addEventListener('release', () => resolve(), { once: true }),
        ),
    )
  })
  await other.waitForFunction(async () =>
    (await navigator.locks.query()).held?.some(
      (lock) => lock.name === 'spliit-oidc',
    ),
  )
}

for (const method of ['hash', 'replaceState']) {
  test(`changing a queued invitation with ${method} cancels submission`, async ({
    page,
  }) => {
    const first = 'a'.repeat(21)
    await page.goto('/join#' + first)
    let submitted = false
    page.on('request', (request) => {
      if (request.url().endsWith('/api/auth/browser')) submitted = true
    })
    // Hold the same origin lock in a second tab while the user changes links.
    const other = await page.context().newPage()
    await other.goto('/groups')
    await holdLock(other)
    await page.getByRole('button', { name: 'Join group' }).click()
    await page.waitForFunction(async () =>
      (await navigator.locks.query()).pending?.some(
        (lock) => lock.name === 'spliit-oidc',
      ),
    )
    await page.evaluate(
      ({ value, method }) => {
        if (method === 'replaceState') {
          history.replaceState(null, '', '#' + 'b'.repeat(21))
          history.replaceState(null, '', '#' + value)
          return
        }
        window.location.hash = 'b'.repeat(21)
        window.location.hash = value
      },
      { value: first, method },
    )
    await other.evaluate(() => window.dispatchEvent(new Event('release')))
    await page.evaluate(() => navigator.locks.request('spliit-oidc', () => {}))
    await expect(page).toHaveURL(origin + '/join#' + first)
    expect(submitted).toBe(false)
  })
}

test('logout cancels a join queued in another tab', async ({
  page,
  context,
}) => {
  const callback = await login(page.request, 'alice')
  expect((await page.request.get(callback.href, options)).status()).toBe(303)
  const guest = await context.newPage()
  await Promise.all([
    page.goto('/groups'),
    guest.goto('/join#' + 'a'.repeat(21)),
  ])
  let submitted = false
  guest.on('request', (request) => {
    if (request.url().endsWith('/api/auth/login')) submitted = true
  })
  await page.route('**/api/auth/logout', async (route) => {
    await guest.getByRole('button', { name: 'Join group' }).click()
    await guest.waitForFunction(async () =>
      (await navigator.locks.query()).pending?.some(
        (lock) => lock.name === 'spliit-oidc',
      ),
    )
    await route.continue()
  })
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await guest.evaluate(() => navigator.locks.request('spliit-oidc', () => {}))
  expect(submitted).toBe(false)
  expect((await group(guest.request, 'unknown')).status()).toBe(401)
})

test('signing out cancels an earlier queued join before membership is granted', async ({
  page,
  context,
  playwright,
}) => {
  const owner = await playwright.request.newContext({ baseURL: origin })
  const ownerCallback = await login(owner, 'alice')
  expect((await owner.get(ownerCallback.href, options)).status()).toBe(303)
  const created = await owner.post('/api/trpc/groups.create', {
    ...options,
    data: {
      json: {
        groupFormValues: {
          name: 'Queued group',
          currency: '$',
          participants: [{ name: 'Alice' }],
        },
      },
    },
  })
  expect(created.status()).toBe(200)
  const { groupId } = (await created.json()).result.data.json
  const { invite } = (await (await group(owner, groupId)).json()).result.data
    .json
  await owner.dispose()
  const callback = await login(page.request, 'bob')
  expect((await page.request.get(callback.href, options)).status()).toBe(303)
  const guest = await context.newPage()
  const other = await context.newPage()
  await Promise.all([
    page.goto('/groups'),
    guest.goto('/join#' + invite),
    other.goto('/groups'),
  ])
  await holdLock(other)
  await guest.getByRole('button', { name: 'Join group' }).click()
  await guest.waitForFunction(async () =>
    (await navigator.locks.query()).pending?.some(
      (lock) => lock.name === 'spliit-oidc',
    ),
  )
  await page.getByRole('button', { name: 'Sign out' }).click()
  await other.evaluate(() => window.dispatchEvent(new Event('release')))
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  const fresh = await playwright.request.newContext({ baseURL: origin })
  const next = await login(fresh, 'bob')
  expect((await fresh.get(next.href, options)).status()).toBe(303)
  expect((await group(fresh, groupId)).status()).toBe(403)
  await fresh.dispose()
})

test('anonymous requests and forged callbacks fail', async ({ request }) => {
  expect((await group(request, 'unknown')).status()).toBe(401)
  expect(
    (await request.post('/api/auth/login', { ...options, form: {} })).status(),
  ).toBe(400)
  await bind(request)
  const browser = (await request.storageState()).cookies.find((c) =>
    c.name.endsWith('spliit-browser'),
  )!
  const empty = await request.post('/api/auth/login', {
    ...options,
    headers: {
      origin,
      cookie: browser.name + '=' + browser.value + '; spliit-session=',
    },
    form: {},
  })
  expect(empty.status()).toBe(400)
  expect(empty.headers()['set-cookie']).toBeUndefined()
  expect(
    (
      await request.get(
        '/api/auth/callback?code=invalid&state=invalid',
        options,
      )
    ).status(),
  ).toBe(400)
  expect(
    (
      await request.post('/api/auth/login', {
        headers: { origin: 'https://example.org' },
      })
    ).status(),
  ).toBe(400)
})

test('rejects cancellation, mismatched nonce and a code bound to another verifier', async ({
  playwright,
}) => {
  for (const tamper of [undefined, 'nonce', 'code_challenge'] as const) {
    const client = await playwright.request.newContext({ baseURL: origin })
    const callback = await login(
      client,
      tamper ? 'alice' : 'cancel',
      undefined,
      tamper,
    )
    expect((await client.get(callback.href, options)).status()).toBe(400)
    expect((await group(client, 'unknown')).status()).toBe(401)
    await client.dispose()
  }
})

test('rejects invalid ID tokens after a successful code exchange', async ({
  playwright,
}) => {
  for (const user of [
    'wrong-issuer',
    'wrong-audience',
    'multiple-audiences',
    'wrong-party',
    'expired',
    'future-issued',
    'wrong-signature',
    'wrong-algorithm',
  ]) {
    const client = await playwright.request.newContext({ baseURL: origin })
    const callback = await login(client, user)
    expect((await client.get(callback.href, options)).status(), user).toBe(400)
    expect((await group(client, 'unknown')).status(), user).toBe(401)
    await client.dispose()
  }
})

test('only the latest pending login can establish a session', async ({
  playwright,
  request,
}) => {
  const first = await login(request, 'alice')
  const cookies = (await request.storageState()).cookies.filter((c) =>
    c.name.endsWith('spliit-browser'),
  )
  const other = await playwright.request.newContext({
    baseURL: origin,
    storageState: { cookies, origins: [] },
  })
  const second = await login(other, 'bob')
  const response = await other.get(second.href, options)
  expect(response.status()).toBe(303)
  expect((await request.get(first.href, options)).status()).toBe(400)
  expect(
    (await request.post('/api/auth/login', { ...options, form: {} })).status(),
  ).toBe(400)
  expect(
    (
      await other.get('/api/trpc/groups.list', {
        params: { input: JSON.stringify({ json: { groupIds: [] } }) },
      })
    ).status(),
  ).toBe(200)
  const delayed = await other.storageState()
  expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
  const stale = await playwright.request.newContext({
    baseURL: origin,
    storageState: delayed,
  })
  expect((await group(stale, 'unknown')).status()).toBe(401)
  await stale.dispose()
  await other.dispose()
})

test('logout during token exchange prevents a session', async ({
  playwright,
  request,
}) => {
  const latePage = await playwright.request.newContext({ baseURL: origin })
  const delayed = await latePage.get('/groups')
  expect(
    delayed
      .headersArray()
      .some(
        (h) =>
          h.name.toLowerCase() === 'set-cookie' &&
          h.value.includes('spliit-browser'),
      ),
  ).toBe(false)
  await latePage.dispose()
  const callback = await login(request, 'paused')
  const other = await playwright.request.newContext({
    baseURL: origin,
    storageState: await request.storageState(),
  })
  const pending = other.get(callback.href, options)
  const control = 'https://localhost:3447/test/'
  try {
    expect(
      (await request.get(control + 'claimed', { timeout: 5000 })).status(),
    ).toBe(200)
    expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
  } finally {
    await request.post(control + 'release')
  }
  expect((await pending).status()).toBe(400)
  expect((await group(other, 'unknown')).status()).toBe(401)
  await other.dispose()
})

test('logout cancels an anonymous login before its response arrives', async ({
  playwright,
  request,
}) => {
  await bind(request)
  const pending = await playwright.request.newContext({
    baseURL: origin,
    storageState: await request.storageState(),
  })
  const callback = await login(pending, 'alice')
  expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
  expect((await pending.get(callback.href, options)).status()).toBe(400)
  expect((await group(pending, 'unknown')).status()).toBe(401)
  await pending.dispose()
})

test('a session awaiting delivery blocks another login until logout', async ({
  playwright,
  request,
}) => {
  const first = await login(request, 'alice')
  expect((await request.get(first.href, options)).status()).toBe(303)
  const state = await request.storageState()
  const pending = await playwright.request.newContext({
    baseURL: origin,
    storageState: {
      cookies: state.cookies.filter((c) => c.name.endsWith('spliit-browser')),
      origins: [],
    },
  })
  expect(
    (await pending.post('/api/auth/login', { ...options, form: {} })).status(),
  ).toBe(400)
  expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
  expect(
    (await pending.post('/api/auth/login', { ...options, form: {} })).status(),
  ).toBe(400)
  await pending.dispose()
})

test('logout cancels a pending callback', async ({ request }) => {
  const callback = await login(request, 'alice')
  expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
  expect((await request.get(callback.href, options)).status()).toBe(400)
  expect((await group(request, 'unknown')).status()).toBe(401)
})

test('login, replay, group isolation, invitation and logout', async ({
  playwright,
  request,
}) => {
  const other = await playwright.request.newContext({ baseURL: origin })
  const callback = await login(request, 'alice')
  const forged = new URL(callback)
  forged.searchParams.set('state', 'x'.repeat(43))
  expect((await request.get(forged.href, options)).status()).toBe(400)
  expect((await other.get(callback.href, options)).status()).toBe(400)
  const duplicate = new URL(callback)
  duplicate.searchParams.append('state', callback.searchParams.get('state')!)
  expect((await request.get(duplicate.href, options)).status()).toBe(400)
  const results = await Promise.all([
    request.get(callback.href, options),
    request.get(callback.href, options),
  ])
  expect(results.map((r) => r.status()).sort()).toEqual([303, 400])
  expect((await request.get(callback.href, options)).status()).toBe(400)
  const created = await request.post('/api/trpc/groups.create', {
    ...options,
    data: {
      json: {
        groupFormValues: {
          name: 'Test group',
          currency: '$',
          participants: [{ name: 'Alice' }],
        },
      },
    },
  })
  expect(created.status()).toBe(200)
  const { groupId } = (await created.json()).result.data.json
  const { invite, group: owned } = (
    await (await group(request, groupId)).json()
  ).result.data.json
  const another = await request.post('/api/trpc/groups.create', {
    ...options,
    data: {
      json: {
        groupFormValues: {
          name: 'Other group',
          currency: '$',
          participants: [{ name: 'Alice' }],
        },
      },
    },
  })
  expect(another.status()).toBe(200)
  const anotherId = (await another.json()).result.data.json.groupId
  expect(
    (await other.get((await login(other, 'bob')).href, options)).status(),
  ).toBe(303)
  expect((await group(other, groupId)).status()).toBe(403)
  expect(
    (
      await other.post('/api/trpc/groups.delete', {
        ...options,
        data: { json: { groupId, groupName: 'Test group' } },
      })
    ).status(),
  ).toBe(403)
  expect(
    (await other.get(`/groups/${groupId}/expenses/export/json`)).status(),
  ).toBe(403)
  expect(
    (
      await other.post('/api/auth/login', { ...options, form: { invite } })
    ).status(),
  ).toBe(303)
  expect((await group(other, groupId)).status()).toBe(200)
  const balances = await other.get('/api/trpc/groups.balances.forUser', {
    params: {
      input: JSON.stringify({
        json: {
          groups: [groupId, anotherId].map((groupId) => ({
            groupId,
            participantId: owned.participants[0].id,
          })),
        },
      }),
    },
  })
  expect(balances.status()).toBe(403)
  const guest = await playwright.request.newContext({ baseURL: origin })
  const guestCallback = await login(guest, 'bob', invite)
  expect((await guest.get(guestCallback.href, options)).status()).toBe(303)
  expect((await group(guest, groupId)).status()).toBe(200)
  await guest.dispose()
  const previous = await request.storageState()
  expect((await request.post('/api/auth/logout', options)).status()).toBe(303)
  const stale = await playwright.request.newContext({
    baseURL: origin,
    storageState: previous,
  })
  expect((await group(stale, groupId)).status()).toBe(401)
  expect(
    (await stale.post('/api/auth/login', { ...options, form: {} })).status(),
  ).toBe(400)
  await stale.dispose()
  const fresh = await playwright.request.newContext({ baseURL: origin })
  expect(
    (await fresh.get((await login(fresh, 'alice')).href, options)).status(),
  ).toBe(303)
  expect((await group(fresh, groupId)).status()).toBe(200)
  const list = await fresh.get('/api/trpc/groups.list', {
    params: { input: JSON.stringify({ json: { groupIds: [] } }) },
  })
  expect(
    (await list.json()).result.data.json.groups.some(
      (g: { id: string }) => g.id === groupId,
    ),
  ).toBe(true)
  await fresh.dispose()
  await other.dispose()
})
