import { AuthLayout } from '@rhino-automotive-glass/auth-ui'
import { branding } from '@/app/lib/branding'

export default function AuthRootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <AuthLayout
      backgroundImage={branding.authBackground}
      backgroundAlt={branding.organization ?? ''}
      title={branding.productName}
      subtitle="Gestión de usuarios y permisos"
    >
      {children}
    </AuthLayout>
  )
}
