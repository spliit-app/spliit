import { randomId } from '@/lib/api'
import { env } from '@/lib/env'
import { accountId, auth } from '@/lib/oidc'
import { POST as route } from 'next-s3-upload/route'

const upload = route.configure({
  key(req, filename) {
    const [, extension] = filename.match(/(\.[^\.]*)$/) ?? [null, '']
    const timestamp = new Date().toISOString()
    const random = randomId()
    return `document-${timestamp}-${random}${extension.toLowerCase()}`
  },
  endpoint: env.S3_UPLOAD_ENDPOINT,
  // forcing path style is only necessary for providers other than AWS
  forcePathStyle: !!env.S3_UPLOAD_ENDPOINT,
})

export async function POST(request: Parameters<typeof upload>[0]) {
  if (
    auth &&
    (request.headers.get('origin') !== auth.origin || !(await accountId()))
  )
    return new Response(null, { status: 403 })
  return upload(request)
}
