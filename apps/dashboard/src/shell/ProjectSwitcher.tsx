import { useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { Button, Menu, MenuItem, MenuTrigger, Popover, Separator } from 'react-aria-components'
import { useProjects } from '../api/hooks'
import { Spinner } from '../ui/Spinner'

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const itemClass =
  'flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 text-sm outline-none focused:bg-accent-wash'

export function ProjectSwitcher({
  projectId,
  onNavigate,
}: {
  projectId?: string
  onNavigate?: () => void
}) {
  const projects = useProjects()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { range } = useSearch({ strict: false }) as { range?: string }

  const current = projects.data?.find((p) => p.id === projectId)

  function goToProject(id: string) {
    // Same page under the new id, keeping only `range`; from a non-project page go to overview.
    const sub = /^\/p\/[^/]+\/([^/]+)/.exec(pathname)?.[1] ?? 'overview'
    onNavigate?.()
    void navigate({ to: `/p/${id}/${sub}` as never, search: { range: range ?? '30d' } as never })
  }

  let label: React.ReactNode
  if (projects.isPending) label = <Spinner size={16} label="Loading projects" />
  else if (projects.isError)
    label = <span className="text-sm font-semibold">Projects unavailable</span>
  else
    label = (
      <>
        <span className="block truncate text-sm font-semibold text-ink">
          {current?.name ?? 'Select project'}
        </span>
        {current ? (
          <span className="block text-xs text-muted">{capitalise(current.role)}</span>
        ) : null}
      </>
    )

  return (
    <MenuTrigger>
      {/* The name must contain the visible text (WCAG 2.5.3), so it reads "Switch project: <name> <role>". */}
      <Button className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-[9px] border border-line bg-surface px-3 py-1.5 text-left">
        <span className="min-w-0">
          <span className="sr-only">Switch project: </span>
          {label}
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="#5c5f66"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </Button>
      <Popover className="w-56 rounded-[10px] border border-line bg-surface p-1 shadow-lg">
        <Menu aria-label="Projects" className="outline-none">
          {projects.isError ? (
            <MenuItem id="retry" className={itemClass} onAction={() => void projects.refetch()}>
              Retry
            </MenuItem>
          ) : (
            (projects.data ?? []).map((p) => (
              <MenuItem
                key={p.id}
                id={p.id}
                textValue={p.name}
                className={itemClass}
                onAction={() => goToProject(p.id)}
              >
                <span className="truncate">{p.name}</span>
                {p.id === projectId ? <span aria-label="Current project">✓</span> : null}
              </MenuItem>
            ))
          )}
          <Separator className="my-1 h-px bg-line" />
          <MenuItem
            id="new"
            className={itemClass}
            onAction={() => {
              onNavigate?.()
              void navigate({ to: '/projects/new' })
            }}
          >
            New project
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  )
}
