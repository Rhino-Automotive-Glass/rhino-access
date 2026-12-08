'use client'

import Link from 'next/link'
import { AuthCallbackError, LoginForm } from '@rhino-automotive-glass/auth-ui'
import { createClient } from '@/app/lib/supabase/client'
import { SIGNUP_ENABLED } from '@/app/lib/auth/constants'

export default function LoginPage() {
  const supabase = createClient()

  return (
    <div className="space-y-6">
      <div className="text-center">
        <h2 className="text-2xl font-bold text-slate-900 mb-2">Welcome</h2>
        <p className="text-sm text-slate-600">Sign in to your account</p>
      </div>

      {/* /auth/callback sends failed email links here as ?error=<code>.
          Shows the fixed message for the code, never the raw value. */}
      <AuthCallbackError />

      {/* Full-page navigation on success, so the proxy sees the new cookies.
          On "Email not confirmed" it offers to resend the confirmation. */}
      <LoginForm supabase={supabase} redirectTo="/" className="max-w-none" />

      <div className="flex flex-col items-center gap-2 text-sm">
        <Link
          href="/forgot-password"
          className="font-medium text-blue-600 hover:text-blue-500"
        >
          Forgot your password?
        </Link>
        {SIGNUP_ENABLED ? (
          <p className="text-slate-600">
            Don&apos;t have an account?{' '}
            <Link
              href="/signup"
              className="font-medium text-blue-600 hover:text-blue-500"
            >
              Sign up
            </Link>
          </p>
        ) : (
          <p className="text-slate-600">
            Access is by invitation. Ask an administrator to invite you.
          </p>
        )}
      </div>
    </div>
  )
}
