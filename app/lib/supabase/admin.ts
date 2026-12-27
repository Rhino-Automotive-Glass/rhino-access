import { createClient } from '@supabase/supabase-js'
import { getInstallation, jwtClaims, supabaseProjectRef } from '@/app/lib/installation'

/**
 * Checks, before any privileged call, that the service key belongs to this
 * installation's project: a service key (never the anon key), for the
 * project NEXT_PUBLIC_SUPABASE_URL names and, for JWT keys, issued like the
 * anon key the browser uses. The installation itself must be valid first
 * (customer, origins, and no customer on Rhino's shared project).
 *
 * Throws without naming any key value.
 */
export function assertAdminProject(env: {
  url: string | undefined
  anonKey: string | undefined
  serviceKey: string | undefined
}) {
  const { url, anonKey, serviceKey } = env
  if (!url) throw new Error('NEXT_PUBLIC_SUPABASE_URL is not set')
  if (!serviceKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set in environment variables')
  if (serviceKey === anonKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY equals the public anon key')
  if (serviceKey.startsWith('sb_publishable_')) throw new Error('SUPABASE_SERVICE_ROLE_KEY is a publishable key')
  const claims = jwtClaims(serviceKey)
  if (claims) {
    if (claims.role !== 'service_role') throw new Error('SUPABASE_SERVICE_ROLE_KEY is not a service_role key')
    const ref = supabaseProjectRef(url)
    if (typeof claims.ref === 'string' && ref && claims.ref !== ref) {
      throw new Error('SUPABASE_SERVICE_ROLE_KEY belongs to another project than NEXT_PUBLIC_SUPABASE_URL')
    }
    const anon = jwtClaims(anonKey)
    if (anon && (anon.iss !== claims.iss || anon.ref !== claims.ref)) {
      throw new Error('SUPABASE_SERVICE_ROLE_KEY and NEXT_PUBLIC_SUPABASE_ANON_KEY belong to different projects')
    }
  } else if (!serviceKey.startsWith('sb_secret_')) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not a Supabase service key')
  }
}

// This client uses the service role key and bypasses RLS. Server-only: only
// route handlers that have already checked the caller's permission use it.
// Next.js never inlines SUPABASE_SERVICE_ROLE_KEY (no NEXT_PUBLIC_ prefix),
// tests/installation.test.ts checks that no client module imports this file,
// and the guard below refuses to run in a browser.
export function createAdminClient() {
  if (typeof window !== 'undefined') {
    throw new Error('The admin client is server-only')
  }
  getInstallation()
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  assertAdminProject({
    url: supabaseUrl,
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceKey: serviceRoleKey,
  })

  return createClient(supabaseUrl!, serviceRoleKey!, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })
}
