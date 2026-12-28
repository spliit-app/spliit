'use client'

import { PropsWithChildren, useEffect, useState } from 'react'

export function OidcForm({
  children,
  logout = false,
}: PropsWithChildren<{ logout?: boolean }>) {
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  return (
    <form
      method="post"
      action={logout ? '/api/auth/logout' : '/api/auth/login'}
      onSubmit={async (event) => {
        event.preventDefault()
        const form = event.currentTarget
        const invitation = new FormData(form).get('invite')
        const address = window.location.href
        let changed = false
        const invalidate = () => {
          changed = true
        }
        window.addEventListener('hashchange', invalidate)
        window.addEventListener('popstate', invalidate)
        // History API updates can change the invitation twice without a hashchange.
        window.navigation?.addEventListener('currententrychange', invalidate)
        try {
          const logoutKey = 'spliit-oidc-logout'
          // Cancel submissions waiting ahead of logout and those that
          // arrive while the logout request is in flight.
          if (logout) localStorage.setItem(logoutKey, crypto.randomUUID())
          const generation = localStorage.getItem(logoutKey)
          const valid = () =>
            form.isConnected &&
            !changed &&
            generation === localStorage.getItem(logoutKey) &&
            address === window.location.href &&
            invitation === new FormData(form).get('invite') &&
            (invitation === null || window.location.hash === '#' + invitation)
          // Serialize the initial cookie write across tabs before starting
          // authorization. Page loads and callbacks never set this cookie.
          await navigator.locks.request('spliit-oidc', async () => {
            if (logout) {
              const response = await fetch(form.action, {
                method: 'POST',
                redirect: 'manual',
              })
              if (response.type !== 'opaqueredirect')
                throw new Error('Sign-out failed')
              localStorage.setItem(logoutKey, crypto.randomUUID())
              window.location.replace('/groups')
              return
            }
            if (!valid()) return
            const response = await fetch('/api/auth/browser', {
              method: 'POST',
            })
            if (response.status !== 204) throw new Error('Browser setup failed')
            if (valid()) form.submit()
          })
        } catch {
          setFailed(true)
        } finally {
          window.removeEventListener('hashchange', invalidate)
          window.removeEventListener('popstate', invalidate)
          window.navigation?.removeEventListener(
            'currententrychange',
            invalidate,
          )
        }
      }}
    >
      <fieldset disabled={!ready}>{children}</fieldset>
      {failed && (
        <p role="alert">Sign-in failed. Try again in a supported browser.</p>
      )}
    </form>
  )
}
