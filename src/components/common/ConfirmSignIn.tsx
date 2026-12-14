import type { ABSAuthResponse } from '@/api/types'

/**
 * Shown by a sign-in landing page that this tab did not start: the link may
 * have come from someone else, carrying THEIR account. Nothing is installed
 * until the person confirms the account by name.
 */
export function ConfirmSignIn({
  me,
  onConfirm,
  onCancel,
}: {
  me: ABSAuthResponse
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="flex max-w-sm flex-col items-center gap-3">
      <p className="text-sm">
        This link will sign you in as <strong>{me.user.username}</strong>.
      </p>
      <p className="text-xs text-muted-foreground">
        If you did not just ask to sign in, or this is not your account, cancel.
      </p>
      <div className="flex gap-2">
        <button className="pill" onClick={onCancel}>
          Cancel
        </button>
        <button className="pill" onClick={onConfirm}>
          Continue as {me.user.username}
        </button>
      </div>
    </div>
  )
}
