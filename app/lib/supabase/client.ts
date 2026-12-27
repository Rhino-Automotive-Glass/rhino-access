import { createBrowserClient } from '@supabase/ssr'
import { getAuthCookieOptions } from '@rhino-automotive-glass/auth-ui/deployment'
import { getInstallation } from '@/app/lib/installation'

export function createClient() {
  const { deployment } = getInstallation()
  // window is missing while a client component renders on the server.
  const host = typeof window === 'undefined'
    ? undefined
    // Deployment mode needs the port (apps on localhost differ only by it)
    // and refuses any host but this app's site. Rhino keeps the hostname,
    // for its shared *.app.rhinoautoglass.mx cookie, exactly as before.
    : deployment ? window.location.host : window.location.hostname
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { cookieOptions: getAuthCookieOptions(host, deployment) }
  )
}
