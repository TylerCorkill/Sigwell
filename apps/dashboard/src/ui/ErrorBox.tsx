import { ApiError } from '../api/http'
import { Button } from './Button'

export function ErrorBox({
  title = 'Something went wrong',
  error,
  onRetry,
}: {
  title?: string
  error: ApiError | Error
  onRetry?: () => void
}) {
  const requestId = error instanceof ApiError ? error.requestId : undefined
  return (
    <div
      role="alert"
      className="rounded-[10px] border border-[#f3c1bc] bg-[#fdecea] px-3.5 py-3 text-sm text-ink"
    >
      <div className="font-semibold text-bad">{title}</div>
      <div className="mt-1">{error.message}</div>
      {requestId ? (
        <div className="mt-1 text-[13px] text-muted">
          Request id: <span className="font-mono">{requestId}</span>
        </div>
      ) : null}
      {onRetry ? (
        <div className="mt-3">
          <Button variant="secondary" onPress={onRetry}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  )
}
