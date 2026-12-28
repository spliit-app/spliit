const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, BASE_URL } =
  process.env

function configuration() {
  if (
    OIDC_ISSUER === undefined &&
    OIDC_CLIENT_ID === undefined &&
    OIDC_CLIENT_SECRET === undefined
  )
    return null
  if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET || !BASE_URL)
    throw new Error('Incomplete OIDC configuration')
  const issuer = new URL(OIDC_ISSUER)
  const base = new URL(BASE_URL)
  if (
    issuer.protocol !== 'https:' ||
    issuer.search ||
    issuer.hash ||
    issuer.username ||
    issuer.password ||
    (issuer.href !== OIDC_ISSUER && issuer.origin !== OIDC_ISSUER) ||
    base.origin !== BASE_URL ||
    (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && base.hostname === 'localhost'))
  )
    throw new Error('Invalid OIDC issuer or public origin')
  return {
    issuer,
    clientId: OIDC_CLIENT_ID,
    secret: OIDC_CLIENT_SECRET,
    origin: base.origin,
    callback: base.origin + '/api/auth/callback',
    secure: base.protocol === 'https:',
  }
}

export const auth = configuration()
