import type { ReactNode } from 'react'

export function PageHeader({
  title,
  sub,
  actions,
}: {
  title: string
  sub?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="m-0 font-display text-[34px] font-semibold tracking-[-0.02em] text-ink">
          {title}
        </h1>
        {sub ? <p className="m-0 mt-1 text-sm text-muted">{sub}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </header>
  )
}
