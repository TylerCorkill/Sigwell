import type { ReactNode } from 'react'

export function Card({
  title,
  sub,
  actions,
  footer,
  children,
}: {
  title?: string
  sub?: ReactNode
  actions?: ReactNode
  footer?: ReactNode
  children?: ReactNode
}) {
  return (
    <section className="rounded-xl border border-line bg-surface px-5 py-[18px]">
      {title || actions ? (
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            {title ? <h2 className="m-0 text-[15px] font-semibold text-ink">{title}</h2> : null}
            {sub ? <p className="m-0 mt-0.5 text-[13px] text-muted">{sub}</p> : null}
          </div>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
      {footer ? (
        <div className="mt-3 border-t border-line-soft pt-3 text-[13px] text-muted">{footer}</div>
      ) : null}
    </section>
  )
}
