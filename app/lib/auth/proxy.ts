// Session refresh, host check and page redirects come from
// @rhino-automotive-glass/auth-ui/server. Guest-only pages (/login, /signup,
// /forgot-password) send signed-in users to /; /auth/* is open;
// /reset-password is open signed out and, signed in, only right after a
// recovery or invite link; every other page needs sign-in.
//
// In deployment mode every matched request, /api/* included, must come to
// this installation's own site: any other host (another port, 127.0.0.1, the
// installation's Stock, a foreign name) gets 400 before a cookie is read or
// written. Rhino (rhino-legacy) keeps serving its zone and the
// rhino-access.vercel.app /api alias, as before.
import type { NextRequest } from 'next/server'
import { createAuthProxy } from '@rhino-automotive-glass/auth-ui/server'
import { getInstallation, type Installation } from '@/app/lib/installation'

let built: { installation: Installation; proxy: ReturnType<typeof createAuthProxy> } | undefined

function accessProxy() {
  const installation = getInstallation()
  if (built?.installation !== installation) {
    built = {
      installation,
      proxy: createAuthProxy({
        supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!,
        supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        deployment: installation.deployment,
        // API routes check the session themselves (requireAuth /
        // requirePermission) and answer 401/403 JSON, which a redirect to
        // /login would break.
        isProtected: (path) => !path.startsWith('/api/'),
      }),
    }
  }
  return built.proxy
}

export function proxy(request: NextRequest) {
  return accessProxy()(request)
}
