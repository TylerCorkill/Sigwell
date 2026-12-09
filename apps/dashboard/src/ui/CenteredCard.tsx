import type { ReactNode } from 'react'

/** Full-page (no sidebar) centred 400 px white card on the page background. */
export function CenteredCard({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-page p-6">
      <div className="w-full max-w-[400px] rounded-xl border border-line bg-surface p-6">
        {children}
      </div>
    </main>
  )
}
