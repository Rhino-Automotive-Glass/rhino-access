'use client'

import { LoginScreen } from '@rhino-automotive-glass/auth-ui'
import { createClient } from '@/app/lib/supabase/client'
import { SIGNUP_ENABLED } from '@/app/lib/auth/constants'
import { getInstallation } from '@/app/lib/installation'

// The whole screen comes from auth-ui, in Spanish: heading, callback error,
// form, links and the invitation notice. With the installation's deployment
// the post-login destination stays on this site: no allowAppRedirect, so a
// `next` naming any other origin, Stock's included, becomes /.
export default function LoginPage() {
  return (
    <LoginScreen
      supabase={createClient()}
      signupEnabled={SIGNUP_ENABLED}
      deployment={getInstallation().deployment}
    />
  )
}
