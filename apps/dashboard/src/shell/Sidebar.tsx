import { Link } from '@tanstack/react-router'
import { UserButton, useUser } from '@clerk/clerk-react'
import { useProjects } from '../api/hooks'
import { useLiveStatus } from '../live/LiveProvider'
import { Logo } from '../ui/Logo'
import { ICONS, NAV, visibleNav, type NavItem } from './nav'
import { ProjectSwitcher } from './ProjectSwitcher'

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const PROVIDERS: Record<string, string> = { oauth_github: 'GitHub', oauth_google: 'Google' }

/** "<Role> · <Provider> sign-in", omitting the parts that are unknown. */
export function userSubtitle(role: string | undefined, provider: string | undefined): string {
  const p = provider ? PROVIDERS[provider] : undefined
  const parts = [role ? capitalise(role) : null, p ? `${p} sign-in` : null].filter(Boolean)
  return parts.join(' · ')
}

function NavIcon({ id, active }: { id: NavItem['icon']; active: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke={active ? '#257de0' : '#5c5f66'}
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[id]} />
    </svg>
  )
}

function NavLink({
  item,
  projectId,
  onNavigate,
}: {
  item: NavItem
  projectId: string
  onNavigate?: () => void
}) {
  const live = useLiveStatus()
  const showDot = item.id === 'live' && live.status === 'open'
  const cls = 'flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm no-underline'
  return (
    // `to` is a plain string (nav.ts), so it is not checked against the route tree.
    <Link
      to={item.to as never}
      params={{ projectId } as never}
      search={((prev: { range?: string }) => ({ range: prev.range })) as never}
      onClick={onNavigate}
      className={`${cls} text-ink`}
      inactiveProps={{ className: `${cls} text-ink` }}
      activeProps={{ className: `${cls} bg-accent-wash font-semibold text-accent-ink` }}
    >
      {({ isActive }: { isActive: boolean }) => (
        <>
          <NavIcon id={item.icon} active={isActive} />
          <span>{item.label}</span>
          {showDot ? (
            <span
              data-testid="live-dot"
              role="img"
              aria-label="Live connection open"
              className="ml-auto size-[7px] rounded-full bg-[#00a36c]"
            />
          ) : null}
        </>
      )}
    </Link>
  )
}

export function Sidebar({ projectId, onNavigate }: { projectId: string; onNavigate?: () => void }) {
  const { user } = useUser()
  const projects = useProjects()
  const role = projects.data?.find((p) => p.id === projectId)?.role
  const name = user?.fullName ?? user?.primaryEmailAddress?.emailAddress ?? user?.id ?? ''
  const subtitle = userSubtitle(role, user?.externalAccounts?.[0]?.provider)

  return (
    <aside className="sticky top-0 flex h-screen w-[232px] shrink-0 flex-col border-r border-line bg-surface px-3 py-[18px]">
      <div className="mb-4 flex items-center gap-2 px-1">
        <Logo />
        <span className="font-display text-[19px] font-bold">Pulse</span>
      </div>
      <ProjectSwitcher projectId={projectId} onNavigate={onNavigate} />
      <nav aria-label="Main" className="mt-4 flex flex-1 flex-col gap-4 overflow-y-auto">
        {visibleNav(NAV).map((g) => (
          <div key={g.group}>
            <div className="mb-1 px-2.5 text-xs font-semibold text-muted">{g.group}</div>
            <div className="flex flex-col gap-0.5">
              {g.items.map((item) => (
                <NavLink key={item.id} item={item} projectId={projectId} onNavigate={onNavigate} />
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="flex items-center gap-2.5 border-t border-line pt-3">
        <UserButton />
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold">{name}</div>
          {subtitle ? <div className="truncate text-xs text-muted">{subtitle}</div> : null}
        </div>
      </div>
    </aside>
  )
}
