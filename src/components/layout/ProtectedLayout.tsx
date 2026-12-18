import { useEffect } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '@/hooks/useAuth'
import { useRuntimeConfig } from '@/hooks/useRuntimeConfig'
import { AppShell } from '@/components/layout/AppShell'
import { msUntilRefresh, refreshAccessToken } from '@/api/client'

export function ProtectedLayout() {
  const { isAuthenticated, isHydrating, hydrate, user, token } = useAuth()
  const { data: runtime } = useRuntimeConfig()

  useEffect(() => {
    void hydrate()
  }, [hydrate])

  // Short-lived tokens (newer ABS): renew shortly before expiry so stream and
  // cover URLs built from the token keep working.
  useEffect(() => {
    if (!isAuthenticated) return
    const wait = msUntilRefresh(token)
    if (wait === null) return
    const id = window.setTimeout(() => void refreshAccessToken(), Math.min(wait, 2_147_000_000))
    return () => window.clearTimeout(id)
  }, [token, isAuthenticated])

  if (isHydrating) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        Loading...
      </div>
    )
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />
  }

  // First-run setup: a slim/aio box that hasn't finished onboarding routes its
  // admin to the wizard. Non-admins just use the app (they can't run setup), and
  // 'hosted' instances are managed by the control plane, never here.
  const isAdmin = user?.type === 'admin' || user?.type === 'root'
  const needsOnboarding =
    runtime && !runtime.onboarded && (runtime.mode === 'slim' || runtime.mode === 'aio')
  if (needsOnboarding && isAdmin) {
    return <Navigate to="/onboarding" replace />
  }

  return <AppShell />
}
