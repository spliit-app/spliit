import { OidcForm } from '@/app/oidc-form'
import { Button } from '@/components/ui/button'
import { accountId, auth } from '@/lib/oidc'
import { PropsWithChildren, Suspense } from 'react'

export default async function GroupsLayout({
  children,
}: PropsWithChildren<{}>) {
  const signedIn = await accountId()
  return (
    <Suspense>
      <main className="flex-1 max-w-screen-md w-full mx-auto px-4 py-6 flex flex-col gap-6">
        {auth && (
          <OidcForm logout={!!signedIn}>
            <Button type="submit" variant="outline">
              {signedIn ? 'Sign out' : 'Sign in'}
            </Button>
          </OidcForm>
        )}
        {(!auth || signedIn) && children}
      </main>
    </Suspense>
  )
}
