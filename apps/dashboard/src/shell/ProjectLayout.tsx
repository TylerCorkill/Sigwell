import { useState, useSyncExternalStore } from 'react'
import { Outlet, useParams, useRouteContext } from '@tanstack/react-router'
import { Dialog, Modal, ModalOverlay } from 'react-aria-components'
import { ApiError } from '../api/http'
import { LiveProvider } from '../live/LiveProvider'
import { ErrorPage } from '../pages/ErrorPage'
import { NoAccessPage } from '../pages/NoAccessPage'
import { Button } from '../ui/Button'
import { Sidebar } from './Sidebar'

const NARROW = '(max-width: 979px)'

function useIsNarrow(): boolean {
  return useSyncExternalStore(
    (cb) => {
      if (typeof matchMedia !== 'function') return () => {}
      const m = matchMedia(NARROW)
      m.addEventListener('change', cb)
      return () => m.removeEventListener('change', cb)
    },
    () => (typeof matchMedia === 'function' ? matchMedia(NARROW).matches : false),
    () => false,
  )
}

export function ProjectLayout() {
  const { projectId } = useParams({ from: '/p/$projectId' })
  const { projectError } = useRouteContext({ from: '/p/$projectId' })
  const narrow = useIsNarrow()
  const [menuOpen, setMenuOpen] = useState(false)

  let body: React.ReactNode
  if (projectError) {
    const noAccess =
      projectError instanceof ApiError &&
      (projectError.status === 403 || projectError.status === 404)
    body = noAccess ? <NoAccessPage /> : <ErrorPage error={projectError} />
  } else {
    body = <Outlet />
  }

  return (
    <LiveProvider key={projectId} projectId={projectId}>
      <div className="flex min-h-screen bg-page">
        {narrow ? null : <Sidebar projectId={projectId} />}
        <div className="min-w-0 flex-1">
          {narrow ? (
            <div className="flex items-center gap-2 border-b border-line bg-surface px-4 py-2">
              <Button aria-label="Open navigation" onPress={() => setMenuOpen(true)}>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="#17181a"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M2 4h12M2 8h12M2 12h12" />
                </svg>
              </Button>
              <ModalOverlay
                isOpen={menuOpen}
                onOpenChange={setMenuOpen}
                isDismissable
                className="fixed inset-0 z-50 bg-black/30"
              >
                <Modal className="h-full w-[232px] bg-surface">
                  <Dialog aria-label="Navigation" className="h-full outline-none">
                    <Sidebar projectId={projectId} onNavigate={() => setMenuOpen(false)} />
                  </Dialog>
                </Modal>
              </ModalOverlay>
            </div>
          ) : null}
          <main className="mx-auto flex max-w-[1240px] flex-col gap-4 px-8 pb-12 pt-7">{body}</main>
        </div>
      </div>
    </LiveProvider>
  )
}
