// The proxy itself is app/lib/auth/proxy.ts (unit-tested there). Next.js
// reads `config` statically, so the matcher stays in this file.
import type { NextRequest } from 'next/server'
import { proxy as accessProxy } from '@/app/lib/auth/proxy'

export function proxy(request: NextRequest) {
  return accessProxy(request)
}

export const config = {
  // Static images excluded: the AuthLayout background must load signed out.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico)$).*)',
  ],
}
