// Email-link callback. All the logic lives in the package
// (@rhino-automotive-glass/auth-ui/server): token-hash and PKCE links,
// recovery and invite links to /reset-password, same-origin `next` only,
// failures to /login?error=<code>. Do not copy that logic back into the app.
// With the installation's deployment (deployment mode) it also refuses any
// host but this app's site, before calling Supabase, and builds every
// destination from the configured site.
import { createAuthCallbackHandler } from '@rhino-automotive-glass/auth-ui/server'
import { createClient } from '@/app/lib/supabase/server'
import { getInstallation, type Installation } from '@/app/lib/installation'

let built: { installation: Installation; handler: ReturnType<typeof createAuthCallbackHandler> } | undefined

export function GET(request: Request) {
  const installation = getInstallation()
  if (built?.installation !== installation) {
    built = { installation, handler: createAuthCallbackHandler({ createClient, deployment: installation.deployment }) }
  }
  return built.handler(request)
}
