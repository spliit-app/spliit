import { auth } from '@/lib/oidc-config'
import { NextRequest, NextResponse } from 'next/server'

export async function proxy(request: NextRequest) {
  const response = NextResponse.next()
  if (!auth || request.method !== 'GET') return response
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

export const config = { matcher: ['/groups/:path*', '/join'] }
