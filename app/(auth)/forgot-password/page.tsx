'use client'

import { ForgotPasswordScreen } from '@rhino-automotive-glass/auth-ui'
import { createClient } from '@/app/lib/supabase/client'
import { getInstallation } from '@/app/lib/installation'

// No resetPath and no redirectTo: the email template appends
// ?token_hash=...&type=recovery to the callback, which routes type=recovery
// to /reset-password. With the installation's deployment the callback is the
// configured site's (never window.location.origin); Rhino keeps
// ${origin}/auth/callback.
export default function ForgotPasswordPage() {
  return <ForgotPasswordScreen supabase={createClient()} deployment={getInstallation().deployment} />
}
