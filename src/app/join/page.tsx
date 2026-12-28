'use client'

import { OidcForm } from '@/app/oidc-form'
import { Button } from '@/components/ui/button'
import { useEffect, useState } from 'react'

export default function JoinPage() {
  const [invite, setInvite] = useState('')
  useEffect(() => {
    const update = () => {
      const value = window.location.hash.slice(1)
      setInvite(/^[\w-]{21}$/.test(value) ? value : '')
    }
    update()
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  return (
    <main className="mx-auto p-6">
      <OidcForm key={invite}>
        <input type="hidden" name="invite" value={invite} />
        <Button type="submit" disabled={!invite}>
          Join group
        </Button>
      </OidcForm>
    </main>
  )
}
