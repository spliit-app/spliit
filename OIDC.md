# OpenID Connect for self-hosted instances

Leave the OIDC variables unset for the usual account-free experience. To require sign-in, set the issuer, client ID and client secret on the server and set `BASE_URL` to the public origin without a trailing slash.

```dotenv
BASE_URL=https://expenses.example.org
OIDC_ISSUER=https://identity.example.org/realms/family
OIDC_CLIENT_ID=spliit
OIDC_CLIENT_SECRET=<client secret from the provider>
```

Register a confidential web client with the exact callback `https://expenses.example.org/api/auth/callback`. Use Authorization Code, query response mode, `client_secret_basic`, `openid`, RS256 ID tokens and mandatory PKCE S256. The provider must advertise S256 in discovery. Match the issuer exactly, including its path. Restrict client access at the provider. Keep the secret out of browser-facing variables. Forward the public Host header and suppress callback query strings in proxy logs. Use HTTPS except for local testing on localhost.

Apply the Prisma migrations before starting the app. By default, Spliit creates an account on the first successful sign-in for each issuer and subject. Set `OIDC_ACCOUNT_MODE=preassigned` to allow sign-in only for identities that already have a Spliit account. An invitation grants group membership to an admitted account. Signing out revokes the current browser's Spliit session and any pending sign-ins. The provider may still have a session. Spliit sessions expire after 24 hours.

Sign-in requires JavaScript and the Web Locks API to coordinate first use across tabs. A new attempt replaces a pending one in the same browser. If a session cookie was lost, clear the site's cookies before retrying.

## Groups and invitations

Creating a group adds it to the creator's account. Use Share to send the invitation link. Anyone who can sign in and has that link can join and share it again. A group URL alone only works for members. The account list replaces browser-local recent groups in this mode. Selecting an active participant remains a local preference.

Groups created without OIDC have no account memberships. Assign them before switching to OIDC if their members need access through their existing group URLs.

Before re-enabling OIDC or changing the client, stop the app and revoke sessions and attempts with `DELETE FROM "OidcBrowser";`. Old invitations and memberships persist across mode changes. To revoke a link, replace its `GroupAccess.invite` with a fresh random 21-character Nano ID. To remove an account from a group, remove the corresponding membership in `_GroupAccessToOidcAccount` and rotate the invitation. Existing members can still share the new link.

## Assign existing groups

1. Stop all app instances and jobs that write to the database. Back up the database and save the current app configuration. Apply the Prisma migrations.
2. From a matching Spliit source checkout with its dependencies and generated Prisma client, export the OIDC variables and `BASE_URL` for the target instance. Set `POSTGRES_PRISMA_URL` to the target database. Use the group IDs from the existing group URLs and get each user's exact `sub` from the provider for this client. Copying names, email addresses or a subject from a different client can assign access to the wrong account.
3. Save a manifest such as `memberships.json` in a location only the operator can read. List each group once and include at least one subject for it.

```json
{
  "issuer": "https://identity.example.org/realms/family",
  "groups": [
    { "groupId": "example-group-id", "subjects": ["provider-subject-1"] }
  ]
}
```

```sh
npm run --silent oidc:assign < memberships.json
npm run --silent oidc:assign -- --apply < memberships.json
```

Run the first command and review the accounts and memberships before running the second. The preview only reads the database. Apply validates the issuer and every group, then commits the whole assignment in one transaction. It keeps existing memberships and invitations, creates an invitation for each newly assigned group and leaves the group's data untouched. Running the same manifest again reports no changes. Treat the manifest and output as private. Neither command reveals invitation tokens.

Start the app with `OIDC_ACCOUNT_MODE=preassigned` if you want to limit sign-in to accounts already in the database. If the instance ran with automatic account creation, audit existing accounts first. Switching modes retains those accounts, their memberships and their sessions. Check that an assigned member can open the original group URL and that an unassigned account cannot. Send new invitation links using Share. A previously shared plain group URL does not enroll anyone.

Keep the apply output with the backup. To roll back during the cutover, stop the app and restore the pre-cutover database backup and configuration before accepting new writes. If writes have resumed, compare the apply output with the current database before removing any accounts or memberships it added. For every group marked `createInvitation`, delete its new `GroupAccess` row if no memberships should remain. If the group has memberships to keep, rotate its invitation to invalidate the issued link. Keep pre-existing invitations and memberships. Unsetting all OIDC variables, including `OIDC_ACCOUNT_MODE`, restores account-free access to every group URL. Use that rollback only where link-based access to all groups is intended.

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

For the migration test, use two app processes sharing a fresh test database. Set `OIDC_ACCOUNT_MODE=preassigned` on the OIDC process and leave the OIDC variables unset on the other. Export the OIDC and database settings in the Playwright shell for the assignment command. Set `E2E_OIDC_LEGACY_URL` to the account-free app origin and add `-g 'operators can assign'` to the Playwright command.
