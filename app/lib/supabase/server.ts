import { createServerClient } from '@supabase/ssr'
import { cookies, headers } from 'next/headers'
import { getAuthCookieOptions } from '@rhino-automotive-glass/auth-ui/server'
import { getInstallation } from '@/app/lib/installation'

export async function createClient() {
  const cookieStore = await cookies()
  const host = (await headers()).get('host')

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      // The installation's cookie name and scope. In deployment mode this
      // throws for a host that is not this app's site (the proxy has already
      // answered 400 to such requests); Rhino keeps its shared zone cookie.
      cookieOptions: getAuthCookieOptions(host, getInstallation().deployment),
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing
            // user sessions.
          }
        },
      },
    }
  )
}
