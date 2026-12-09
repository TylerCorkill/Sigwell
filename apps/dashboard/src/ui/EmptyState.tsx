import type { ReactNode } from 'react'

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string
  body?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center p-8 text-center">
      <div className="text-[15px] font-semibold text-ink">{title}</div>
      {body ? <div className="mt-1 text-[13px] text-muted">{body}</div> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  )
}
