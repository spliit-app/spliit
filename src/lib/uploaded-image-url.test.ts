import { env } from './env'
import { getUploadKeyFromUrl, isAllowedUploadUrl } from './uploaded-image-url'

// The helper derives its allow-list from the S3 upload configuration in `env`.
// Mock it with a mutable object so each test can set the relevant variables;
// `getAllowedUploadHosts` reads these properties live on every call.
jest.mock('./env', () => ({ env: {} }))

const mockEnv = env as {
  S3_UPLOAD_ENDPOINT?: string
  S3_UPLOAD_BUCKET?: string
  S3_UPLOAD_REGION?: string
  S3_PUBLIC_URL_BASE?: string
}

describe('isAllowedUploadUrl', () => {
  afterEach(() => {
    delete mockEnv.S3_UPLOAD_ENDPOINT
    delete mockEnv.S3_UPLOAD_BUCKET
    delete mockEnv.S3_UPLOAD_REGION
    delete mockEnv.S3_PUBLIC_URL_BASE
  })

  describe('with a custom S3 endpoint configured', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com'
    })

    it('allows a URL on the configured endpoint host', () => {
      expect(
        isAllowedUploadUrl('https://minio.example.com/bucket/receipt.jpg'),
      ).toBe(true)
    })

    it('allows the endpoint host regardless of port', () => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com:9000'
      expect(
        isAllowedUploadUrl('https://minio.example.com:9000/bucket/receipt.jpg'),
      ).toBe(true)
    })

    it('rejects a different host (SSRF / denial-of-wallet attempt)', () => {
      expect(isAllowedUploadUrl('https://evil.example.com/receipt.jpg')).toBe(
        false,
      )
    })

    it('rejects a subdomain of the allowed host', () => {
      expect(
        isAllowedUploadUrl('https://minio.example.com.evil.com/receipt.jpg'),
      ).toBe(false)
    })

    it('allows http as well as https', () => {
      expect(
        isAllowedUploadUrl('http://minio.example.com/bucket/receipt.jpg'),
      ).toBe(true)
    })

    it('rejects non-http(s) schemes even when the host matches', () => {
      expect(isAllowedUploadUrl('ftp://minio.example.com/receipt.jpg')).toBe(
        false,
      )
      expect(isAllowedUploadUrl('gopher://minio.example.com/x')).toBe(false)
    })
  })

  describe('with the AWS bucket/region fallback', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_BUCKET = 'my-bucket'
      mockEnv.S3_UPLOAD_REGION = 'eu-central-1'
    })

    it('allows the derived bucket.s3.region.amazonaws.com host', () => {
      expect(
        isAllowedUploadUrl(
          'https://my-bucket.s3.eu-central-1.amazonaws.com/receipts/1.png',
        ),
      ).toBe(true)
    })

    it('rejects the same bucket in a different region', () => {
      expect(
        isAllowedUploadUrl(
          'https://my-bucket.s3.us-east-1.amazonaws.com/receipts/1.png',
        ),
      ).toBe(false)
    })

    it('rejects an unrelated host', () => {
      expect(isAllowedUploadUrl('https://attacker.com/receipts/1.png')).toBe(
        false,
      )
    })
  })

  describe('precedence of endpoint over bucket/region', () => {
    it('uses only the endpoint host when both are configured', () => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com'
      mockEnv.S3_UPLOAD_BUCKET = 'my-bucket'
      mockEnv.S3_UPLOAD_REGION = 'eu-central-1'

      expect(
        isAllowedUploadUrl('https://minio.example.com/bucket/receipt.jpg'),
      ).toBe(true)
      // The AWS-derived host is not trusted because the endpoint branch wins.
      expect(
        isAllowedUploadUrl(
          'https://my-bucket.s3.eu-central-1.amazonaws.com/receipts/1.png',
        ),
      ).toBe(false)
    })
  })

  describe('malformed input', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com'
    })

    it('rejects strings that are not URLs', () => {
      expect(isAllowedUploadUrl('not a url')).toBe(false)
      expect(isAllowedUploadUrl('')).toBe(false)
      expect(isAllowedUploadUrl('/relative/path.jpg')).toBe(false)
    })

    it('rejects javascript: and data: URLs', () => {
      expect(isAllowedUploadUrl('javascript:alert(1)')).toBe(false)
      expect(isAllowedUploadUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(
        false,
      )
    })
  })

  describe('with no S3 configuration', () => {
    it('rejects every URL because the allow-list is empty', () => {
      expect(
        isAllowedUploadUrl('https://minio.example.com/bucket/receipt.jpg'),
      ).toBe(false)
      expect(
        isAllowedUploadUrl(
          'https://my-bucket.s3.eu-central-1.amazonaws.com/receipts/1.png',
        ),
      ).toBe(false)
    })
  })

  describe('with a public URL base configured', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://account.r2.cloudflarestorage.com'
      mockEnv.S3_PUBLIC_URL_BASE = 'https://pub-abc123.r2.dev'
    })

    it('allows URLs on the public base host', () => {
      expect(
        isAllowedUploadUrl('https://pub-abc123.r2.dev/document-1.jpg'),
      ).toBe(true)
    })

    it('keeps the upload endpoint host allowed', () => {
      expect(
        isAllowedUploadUrl(
          'https://account.r2.cloudflarestorage.com/my-bucket/document-1.jpg',
        ),
      ).toBe(true)
    })

    it('rejects an unrelated host', () => {
      expect(
        isAllowedUploadUrl('https://evil.example.com/document-1.jpg'),
      ).toBe(false)
    })
  })

  describe('with an unparseable endpoint', () => {
    it('contributes no allowed host and rejects everything', () => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'http://[not a valid url'
      expect(
        isAllowedUploadUrl('https://minio.example.com/bucket/receipt.jpg'),
      ).toBe(false)
    })
  })
})

describe('getUploadKeyFromUrl', () => {
  afterEach(() => {
    delete mockEnv.S3_UPLOAD_ENDPOINT
    delete mockEnv.S3_UPLOAD_BUCKET
    delete mockEnv.S3_UPLOAD_REGION
    delete mockEnv.S3_PUBLIC_URL_BASE
  })

  describe('on AWS', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_BUCKET = 'my-bucket'
      mockEnv.S3_UPLOAD_REGION = 'eu-central-1'
    })

    it('returns the path as the key', () => {
      expect(
        getUploadKeyFromUrl(
          'https://my-bucket.s3.eu-central-1.amazonaws.com/document-2026-10-10T12:00:00.000Z-abc.jpg',
        ),
      ).toBe('document-2026-10-10T12:00:00.000Z-abc.jpg')
    })

    it('decodes percent-encoded characters', () => {
      expect(
        getUploadKeyFromUrl(
          'https://my-bucket.s3.eu-central-1.amazonaws.com/next-s3-uploads/1/my%20receipt.jpg',
        ),
      ).toBe('next-s3-uploads/1/my receipt.jpg')
    })

    it('returns null for a URL outside the bucket', () => {
      expect(
        getUploadKeyFromUrl('https://other.example.com/document-1.jpg'),
      ).toBeNull()
    })
  })

  describe('with a custom endpoint', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_BUCKET = 'my-bucket'
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com:9000'
    })

    it('strips the bucket from the path-style URL', () => {
      expect(
        getUploadKeyFromUrl(
          'https://minio.example.com:9000/my-bucket/document-1.jpg',
        ),
      ).toBe('document-1.jpg')
    })

    it('strips a path the endpoint is mounted under', () => {
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com/s3/'
      expect(
        getUploadKeyFromUrl('https://minio.example.com/s3/my-bucket/doc.jpg'),
      ).toBe('doc.jpg')
    })

    it('returns null for another bucket on the same host', () => {
      expect(
        getUploadKeyFromUrl(
          'https://minio.example.com:9000/other-bucket/document-1.jpg',
        ),
      ).toBeNull()
    })

    it('returns null for the bucket root', () => {
      expect(
        getUploadKeyFromUrl('https://minio.example.com:9000/my-bucket/'),
      ).toBeNull()
    })
  })

  describe('with a public URL base', () => {
    beforeEach(() => {
      mockEnv.S3_UPLOAD_BUCKET = 'my-bucket'
      mockEnv.S3_UPLOAD_ENDPOINT = 'https://account.r2.cloudflarestorage.com'
      mockEnv.S3_PUBLIC_URL_BASE = 'https://pub-abc123.r2.dev'
    })

    it('returns the key from the public URL', () => {
      expect(
        getUploadKeyFromUrl('https://pub-abc123.r2.dev/document-1.jpg'),
      ).toBe('document-1.jpg')
    })

    it('handles a base mounted under a path', () => {
      mockEnv.S3_PUBLIC_URL_BASE = 'https://cdn.example.com/receipts'
      expect(
        getUploadKeyFromUrl('https://cdn.example.com/receipts/2026/doc.jpg'),
      ).toBe('2026/doc.jpg')
    })

    it('returns null for the base root', () => {
      expect(getUploadKeyFromUrl('https://pub-abc123.r2.dev/')).toBeNull()
    })
  })

  it('returns null when no bucket is configured', () => {
    mockEnv.S3_UPLOAD_ENDPOINT = 'https://minio.example.com'
    expect(
      getUploadKeyFromUrl('https://minio.example.com/my-bucket/doc.jpg'),
    ).toBeNull()
  })
})
