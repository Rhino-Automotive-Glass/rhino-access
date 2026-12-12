'use client'

// Password change for signed-in users, from @rhino-automotive-glass/auth-ui.
// In the (dashboard) group, so the proxy and the dashboard layout require
// sign-in. The form checks the current password with a sign-in before it
// changes anything.
import Link from 'next/link'
import { ChangePasswordForm } from '@rhino-automotive-glass/auth-ui'
import { createClient } from '@/app/lib/supabase/client'
import { MIN_PASSWORD_LENGTH } from '@/app/lib/auth/constants'

export default function ChangePasswordPage() {
  const supabase = createClient()

  return (
    <main className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
      {/* The form is Spanish (auth-ui), so its heading and back link are too. */}
      <div lang="es" className="mx-auto max-w-sm">
        <Link href="/" className="btn btn-ghost btn-sm mb-4 -ml-3">
          &larr; Volver a mis apps
        </Link>
        <h1 className="mb-6 text-2xl font-bold text-white">Cambiar contraseña</h1>
        {/* auth-ui's forms are styled for a light surface (dark labels), so
            they sit on a light card inside the dark shell. */}
        <div className="rounded-2xl bg-white/95 p-6 shadow-2xl shadow-black/40 ring-1 ring-white/10">
          <ChangePasswordForm
            supabase={supabase}
            minLength={MIN_PASSWORD_LENGTH}
            className="max-w-none"
          />
        </div>
      </div>
    </main>
  )
}
