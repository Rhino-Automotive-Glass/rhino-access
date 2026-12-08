'use client'

// Password change for signed-in users, from @rhino-automotive-glass/auth-ui.
// In the (dashboard) group, so the proxy and the dashboard layout require
// sign-in. The form checks the current password with a sign-in before it
// changes anything.
import { ChangePasswordForm } from '@rhino-automotive-glass/auth-ui'
import { createClient } from '@/app/lib/supabase/client'
import { MIN_PASSWORD_LENGTH } from '@/app/lib/auth/constants'

export default function ChangePasswordPage() {
  const supabase = createClient()

  return (
    <main className="container mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <div className="mx-auto max-w-sm space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">Change password</h1>
        <ChangePasswordForm
          supabase={supabase}
          minLength={MIN_PASSWORD_LENGTH}
          className="max-w-none"
        />
      </div>
    </main>
  )
}
