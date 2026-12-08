// Session refresh and page redirects come from @rhino-automotive-glass/auth-ui.
// Guest-only pages (/login, /signup, /forgot-password) send signed-in users to
// /; /auth/* and /reset-password are open; every other page needs sign-in.
import { createAuthProxy } from '@rhino-automotive-glass/auth-ui/server'

export const proxy = createAuthProxy({
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!,
  supabaseKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  // API routes check the session themselves (requireAuth / requirePermission)
  // and answer 401/403 JSON, which a redirect to /login would break. The
  // legacy email-link routes /api/auth/callback and /api/auth/confirm are
  // reached signed out, so they must not be redirected either.
  isProtected: (path) => !path.startsWith('/api/'),
})

export const config = {
  // Static images excluded: the AuthLayout background must load signed out.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico)$).*)',
  ],
}
