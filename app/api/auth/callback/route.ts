// Legacy email-link route. Links sent before the move to /auth/callback still
// point here, so it runs the same package handler until it is removed.
// Remove it, and its mention in proxy.ts, once those links have expired
// (otp_expiry is 1 h; keep it at least 24 h after deploy).
import { createAuthCallbackHandler } from '@rhino-automotive-glass/auth-ui/server'
import { createClient } from '@/app/lib/supabase/server'

export const GET = createAuthCallbackHandler({ createClient })
