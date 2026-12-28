// Disposable loopback provider for oidc.spec.ts. Never deploy this fixture.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { decodeJwt, exportJWK, generateKeyPair, SignJWT } from 'jose'
import Provider from 'oidc-provider'

const issuer = 'https://localhost:3447'
const signing = await generateKeyPair('RS256', { extractable: true })
const key = {
  ...(await exportJWK(signing.privateKey)),
  kid: 'fixture',
  use: 'sig',
}
const provider = new Provider(issuer, {
  jwks: { keys: [key] },
  clients: [
    {
      client_id: 'spliit',
      client_secret: process.env.OIDC_CLIENT_SECRET,
      redirect_uris: [process.env.BASE_URL + '/api/auth/callback'],
      response_types: ['code'],
      grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'client_secret_basic',
    },
  ],
  pkce: { required: () => true },
  features: { devInteractions: { enabled: false } },
  interactions: {
    url: (_ctx, interaction) => '/interaction/' + interaction.uid,
  },
  findAccount: async (_ctx, sub) => ({
    accountId: sub,
    claims: async () => ({ sub }),
  }),
  cookies: { keys: [crypto.randomUUID()] },
})
// Let the provider validate the grant and PKCE first. Only the test
// identities below get deliberately invalid ID tokens in the response.
const invalidClaims = {
  'wrong-issuer': { iss: 'https://other.example.org' },
  'wrong-audience': { aud: 'other-client' },
  'multiple-audiences': { aud: ['spliit', 'other-client'] },
  'wrong-party': { azp: 'other-client' },
  expired: { exp: 1 },
  'future-issued': { iat: 4000000000 },
  'wrong-signature': {},
  'wrong-algorithm': {},
}
const claimed = Promise.withResolvers()
const release = Promise.withResolvers()
provider.use(async (ctx, next) => {
  await next()
  if (!ctx.body?.id_token) return
  const claims = decodeJwt(ctx.body.id_token)
  if (claims.sub === 'paused') {
    claimed.resolve()
    await release.promise
  }
  if (!Object.hasOwn(invalidClaims, claims.sub)) return
  const alg = claims.sub === 'wrong-algorithm' ? 'PS256' : 'RS256'
  const signer =
    claims.sub === 'wrong-signature' ? await generateKeyPair('RS256') : signing
  ctx.body.id_token = await new SignJWT({
    ...claims,
    ...invalidClaims[claims.sub],
  })
    .setProtectedHeader({ alg, kid: key.kid })
    .sign(signer.privateKey)
})

const callback = provider.callback()
createServer(
  { key: readFileSync('key.pem'), cert: readFileSync('cert.pem') },
  async (req, res) => {
    try {
      if (req.url === '/test/claimed') {
        await claimed.promise
        return res.end()
      }
      if (req.url === '/test/release' && req.method === 'POST') {
        release.resolve()
        return res.end()
      }
      if (!req.url.startsWith('/interaction/')) return callback(req, res)
      const { prompt, params, session } = await provider.interactionDetails(
        req,
        res,
      )
      if (prompt.name === 'login') {
        if (
          params.code_challenge_method !== 'S256' ||
          !params.nonce ||
          !params.state
        )
          throw Error()
        console.log('S256 with nonce and state')
        res.setHeader('content-type', 'text/html')
        if (req.method === 'GET')
          return res.end(
            '<form method="post"><button name="user" value="alice">Alice</button><button name="user" value="bob">Bob</button><button name="user" value="cancel">Cancel</button></form>',
          )
        const body = await Array.fromAsync(req)
        const user = new URLSearchParams(Buffer.concat(body).toString()).get(
          'user',
        )
        if (
          !['alice', 'bob', 'cancel', 'paused'].includes(user) &&
          !/^legacy-(member|guest|unassigned)-[a-z0-9]+$/.test(user) &&
          !Object.hasOwn(invalidClaims, user)
        )
          throw Error()
        return await provider.interactionFinished(
          req,
          res,
          user === 'cancel'
            ? { error: 'access_denied' }
            : { login: { accountId: user } },
          { mergeWithLastSubmission: false },
        )
      }
      const grant = new provider.Grant({
        accountId: session.accountId,
        clientId: params.client_id,
      })
      grant.addOIDCScope('openid')
      await provider.interactionFinished(req, res, {
        consent: { grantId: await grant.save() },
      })
    } catch {
      res.statusCode = 500
      res.end('Error')
    }
  },
).listen(3447, '127.0.0.1')
