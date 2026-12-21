import { createClient } from '@/app/lib/supabase/server'
import { redirect } from 'next/navigation'
import Header from '@/app/components/Header'
import ShellBackground from '@/app/components/launcher/ShellBackground'
import { signOut } from '@/app/lib/auth/actions'
import { RoleProvider } from '@/app/contexts/RoleContext'
import ToastContainer from '@/app/components/ui/Toast'
import { branding } from '@/app/lib/branding'

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect('/login')
  }

  return (
    <RoleProvider>
      {/* The launcher look (rhino-launcher), for every signed-in page. */}
      <div className="app-shell min-h-screen bg-slate-950 text-slate-100">
        <ShellBackground />
        <div className="relative z-10 flex min-h-screen flex-col">
          <Header onSignOut={signOut} />
          <div className="flex-1">{children}</div>
          <footer className="border-t border-white/5 px-6 py-5">
            <p className="mx-auto max-w-6xl text-center text-xs text-slate-500">
              {branding.organization ? `© ${new Date().getFullYear()} ${branding.organization} · ` : ''}Internal use only
            </p>
          </footer>
        </div>
      </div>
      <ToastContainer />
    </RoleProvider>
  )
}
