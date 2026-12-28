# OpenID Connect for self-hosted instances

Leave all three OIDC variables unset for the usual account-free experience. To require sign-in, set them together on the server and set `BASE_URL` to the public origin without a trailing slash.

```dotenv
BASE_URL=https://expenses.example.org
OIDC_ISSUER=https://identity.example.org/realms/family
OIDC_CLIENT_ID=spliit
OIDC_CLIENT_SECRET=<client secret from the provider>
```

Register a confidential web client with the exact callback `https://expenses.example.org/api/auth/callback`. Use Authorization Code, query response mode, `client_secret_basic`, `openid`, RS256 ID tokens and mandatory PKCE S256. The provider must advertise S256 in discovery. Match the issuer exactly, including its path. Restrict client access at the provider. Keep the secret out of browser-facing variables. Forward the public Host header and suppress callback query strings in proxy logs. Use HTTPS except for local testing on localhost.

Apply the Prisma migrations before starting the app. Each verified issuer and subject gets a separate account. Signing out revokes the current browser's Spliit session and any pending sign-ins. The provider may still have a session. Spliit sessions expire after 24 hours.

Sign-in requires JavaScript and the Web Locks API to coordinate first use across tabs. A new attempt replaces a pending one in the same browser. If a session cookie was lost, clear the site's cookies before retrying.

## Groups and invitations

Creating a group adds it to the creator's account. Use Share to send the invitation link. Anyone who can sign in and has that link can join and share it again. A group URL alone only works for members. The account list replaces browser-local recent groups in this mode. Selecting an active participant remains a local preference.

Existing groups have no account memberships. Enabling OIDC makes those groups inaccessible until an administrator assigns access. Back up the database before switching. Removing all three variables restores link-based access to every group, including those created while OIDC was enabled. Only do this on an instance where that access is intended.

Before re-enabling OIDC or changing the client, stop the app and revoke sessions and attempts with `DELETE FROM "OidcBrowser";`. Old invitations and memberships persist across mode changes. To revoke a link, replace its `GroupAccess.invite` with a fresh random 21-character Nano ID. To remove an account from a group, remove the corresponding membership in `_GroupAccessToOidcAccount` and rotate the invitation. Existing members can still share the new link.

## Test on a disposable instance

Use a fresh PostgreSQL database and the usual Spliit setup. In a separate temporary directory, copy `e2e/oidc-provider.mjs`, install `oidc-provider@9.16.4`, and create a local certificate.

```sh
npm install oidc-provider@9.16.4 jose@6.3.1
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout key.pem -out cert.pem
export BASE_URL=http://localhost:3418 OIDC_CLIENT_ID=spliit OIDC_ISSUER=https://localhost:3447
export OIDC_CLIENT_SECRET="$(openssl rand -hex 32)"
export NODE_EXTRA_CA_CERTS="$PWD/cert.pem"
node oidc-provider.mjs
```

Use the same environment for the app and Playwright. Start Spliit with `npm run dev -- --webpack -p 3418` and run `E2E_BASE_URL=http://localhost:3418 E2E_OIDC=1 npx playwright test e2e/oidc.spec.ts --trace off --workers 1`. The provider uses disposable accounts and an in-memory store. It issues intentionally invalid ID tokens for the negative tests. Never run this fixture against a production instance.
