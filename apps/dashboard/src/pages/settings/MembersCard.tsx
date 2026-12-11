import { useState } from 'react'
import { useAuth } from '@clerk/react'
import { useNavigate } from '@tanstack/react-router'
import { useMembers, useRemoveMember } from '../../api/hooks'
import type { Member } from '../../api/types'
import { useColor } from '../../theme'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { ErrorBox } from '../../ui/ErrorBox'
import { AddMemberForm } from './AddMemberForm'
import { ConfirmDialog } from './ConfirmDialog'
import { Skeleton } from './Skeleton'
import { genericError, isApiError, type ErrorText } from './errors'

export const displayName = (m: Member): string => m.name || m.email || m.userId

export function initials(m: Pick<Member, 'name' | 'email'>): string {
  const words = (m.name ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length > 0)
    return words
      .slice(0, 2)
      .map((w) => w[0]!)
      .join('')
      .toUpperCase()
  const e = (m.email ?? '').trim()
  return e ? e[0]!.toUpperCase() : '?'
}

const ROLE_BADGE: Record<Member['role'], string> = {
  owner: 'bg-accent-wash text-accent-ink',
  viewer: 'bg-[#ecece8] text-[#3d3f44]',
  admin: 'bg-[#f1edfc] text-[#4b32b8]',
}

function Avatar({ member }: { member: Member }) {
  const color = useColor()(member.userId, 'member')
  if (member.image) {
    return <img src={member.image} alt="" className="size-[34px] rounded-full object-cover" />
  }
  return (
    <span
      aria-hidden="true"
      className="flex size-[34px] items-center justify-center rounded-full text-[13px] font-bold text-ink"
      // The member's colour tints the circle; text in the entity colour on its own tint is ~3.4:1.
      style={{ background: `${color}26`, boxShadow: `inset 0 0 0 1.5px ${color}` }}
    >
      {initials(member)}
    </span>
  )
}

const ROLE_TABLE: { action: string; viewer: boolean; owner: boolean }[] = [
  { action: 'View dashboards, run queries, live pages', viewer: true, owner: true },
  { action: 'Add and remove members', viewer: false, owner: true },
  { action: 'Create and revoke write keys', viewer: false, owner: true },
]

const Mark = ({ yes }: { yes: boolean }) => (
  <span aria-label={yes ? 'allowed' : 'not allowed'}>{yes ? '✓' : '—'}</span>
)

function RolesTable() {
  return (
    <details className="mt-3 text-[13px]">
      <summary className="cursor-pointer font-semibold text-accent-ink">
        What each role can do
      </summary>
      <table className="mt-2 w-full border-collapse text-left text-[13px]">
        <thead>
          <tr className="text-muted">
            <th className="py-1 font-semibold">Action</th>
            <th className="py-1 text-center font-semibold">viewer</th>
            <th className="py-1 text-center font-semibold">owner</th>
          </tr>
        </thead>
        <tbody>
          {ROLE_TABLE.map((r) => (
            <tr key={r.action} className="border-t border-line-soft">
              <td className="py-1.5">{r.action}</td>
              <td className="py-1.5 text-center">
                <Mark yes={r.viewer} />
              </td>
              <td className="py-1.5 text-center">
                <Mark yes={r.owner} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}

export function MembersCard({ projectId, isOwner }: { projectId: string; isOwner: boolean }) {
  const members = useMembers(projectId)
  const remove = useRemoveMember(projectId)
  const { userId: me } = useAuth()
  const navigate = useNavigate()
  const [target, setTarget] = useState<Member | null>(null)
  const [error, setError] = useState<ErrorText | null>(null)
  const isSelf = target !== null && target.userId === me

  function close() {
    setTarget(null)
    setError(null)
    remove.reset()
  }

  function confirm() {
    if (!target) return
    setError(null)
    remove.mutate(
      { userId: target.userId, isSelf },
      {
        onSuccess: () => {
          const wasSelf = isSelf
          close()
          if (wasSelf) void navigate({ to: '/' })
        },
        onError: (e) => {
          if (isApiError(e, 409, 'last_owner')) {
            setError({ message: 'A project needs at least one owner. This is the last one.' })
          } else if (isApiError(e, 404, 'not_found')) {
            setError({ message: 'This person is no longer a member.' })
            void members.refetch()
          } else {
            setError(genericError(e))
          }
        },
      },
    )
  }

  return (
    <Card title="Members">
      {members.isPending ? (
        <Skeleton rows={3} />
      ) : members.isError ? (
        <ErrorBox error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <ul role="list" className="m-0 list-none p-0">
          {members.data.map((m) => {
            const name = displayName(m)
            return (
              <li
                key={m.userId}
                className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line-soft py-2 last:border-b-0"
              >
                <Avatar member={m} />
                <div className="min-w-0">
                  <div className={`truncate font-semibold ${m.name || m.email ? '' : 'font-mono'}`}>
                    {name}
                    {m.userId === me ? (
                      <span className="font-normal text-muted"> (you)</span>
                    ) : null}
                  </div>
                  {m.email && m.email !== name ? (
                    <div className="truncate text-[12.5px] text-muted">{m.email}</div>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11.5px] font-bold ${ROLE_BADGE[m.role]}`}
                  >
                    {m.role}
                  </span>
                  {isOwner ? (
                    <Button
                      variant="secondary"
                      aria-label={`Remove ${name}`}
                      onPress={() => setTarget(m)}
                      className="min-h-9 border-transparent bg-transparent px-2 text-[13px] text-bad"
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {isOwner ? <AddMemberForm projectId={projectId} /> : null}
      <RolesTable />
      <ConfirmDialog
        isOpen={target !== null}
        onClose={close}
        title={target ? `Remove ${displayName(target)}?` : ''}
        body={
          <>
            They lose access to this project right away, including open Live pages.
            {isSelf ? ' You will lose access to this project.' : ''}
          </>
        }
        confirmLabel="Remove"
        isPending={remove.isPending}
        error={error}
        onConfirm={confirm}
      />
    </Card>
  )
}
