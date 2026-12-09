import { useEffect, useRef, useState } from 'react'
import { useKeys, useRevokeKey } from '../../api/hooks'
import type { KeyEnvironment, WriteKey } from '../../api/types'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { ErrorBox } from '../../ui/ErrorBox'
import { ConfirmDialog } from './ConfirmDialog'
import { CopyButton } from './CopyButton'
import { CreateKeyForm } from './CreateKeyForm'
import { fmtDate, genericError, isApiError, type ErrorText } from './errors'
import { Skeleton } from './Skeleton'

/** Active keys keep the server order (newest first); revoked ones are split off. */
export function splitKeys(keys: WriteKey[]): { active: WriteKey[]; revoked: WriteKey[] } {
  return {
    active: keys.filter((k) => k.revokedAt === null),
    revoked: keys.filter((k) => k.revokedAt !== null),
  }
}

const ENV_BADGE: Record<KeyEnvironment, string> = {
  production: 'bg-good-wash text-good',
  staging: 'bg-warn-wash text-warn-ink',
  development: 'bg-[#ecece8] text-[#3d3f44]',
}

const BADGE = 'rounded px-1.5 py-0.5 text-[11.5px] font-bold'

function KeyRow({
  k,
  highlight,
  onRevoke,
}: {
  k: WriteKey
  highlight: boolean
  onRevoke?: (k: WriteKey) => void
}) {
  const revoked = k.revokedAt !== null
  return (
    <li
      data-highlight={highlight ? 'true' : undefined}
      className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 border-b border-line-soft py-[9px] text-[13px] last:border-b-0 ${highlight ? 'bg-accent-wash' : ''}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`${BADGE} bg-accent-wash text-accent-ink`}>write</span>
          <span className={`${BADGE} ${ENV_BADGE[k.environment]}`}>{k.environment}</span>
          <span className="font-semibold">{k.name}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <code
            className={`font-mono text-[12.5px] [overflow-wrap:anywhere] ${revoked ? 'text-muted line-through' : ''}`}
          >
            {k.key}
          </code>
          <CopyButton text={k.key} ariaLabel={`Copy key ${k.name}`} />
        </div>
        <div className="mt-0.5 text-muted">
          {revoked ? `Revoked ${fmtDate(k.revokedAt!)}` : `Created ${fmtDate(k.createdAt)}`}
        </div>
      </div>
      {onRevoke && !revoked ? (
        <Button
          variant="secondary"
          aria-label={`Revoke ${k.name}`}
          onPress={() => onRevoke(k)}
          className="min-h-[34px]"
        >
          Revoke
        </Button>
      ) : null}
    </li>
  )
}

export function KeysCard({
  projectId,
  isOwner,
  createKeyOpen,
  setCreateKeyOpen,
}: {
  projectId: string
  isOwner: boolean
  createKeyOpen: boolean
  setCreateKeyOpen: (open: boolean) => void
}) {
  const keys = useKeys(projectId)
  const revoke = useRevokeKey(projectId)
  const [target, setTarget] = useState<WriteKey | null>(null)
  const [error, setError] = useState<ErrorText | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  function close() {
    setTarget(null)
    setError(null)
    revoke.reset()
  }

  function confirm() {
    if (!target) return
    setError(null)
    revoke.mutate(target.id, {
      onSuccess: close,
      onError: (e) => {
        if (isApiError(e, 404, 'not_found')) {
          setError({ message: 'This key no longer exists.' })
          void keys.refetch()
        } else {
          setError(genericError(e))
        }
      },
    })
  }

  function created(k: WriteKey) {
    setCreateKeyOpen(false)
    setHighlightId(k.id)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHighlightId(null), 3000)
  }

  const { active, revoked } = splitKeys(keys.data ?? [])

  return (
    <Card
      title="Write keys"
      sub="Write keys only send events. They are public by design and ship in your page source (doc 06 §5), so they're always shown in full."
    >
      {keys.isPending ? (
        <Skeleton rows={2} />
      ) : keys.isError ? (
        <ErrorBox error={keys.error} onRetry={() => void keys.refetch()} />
      ) : (
        <>
          {active.length > 0 ? (
            <ul role="list" aria-label="Active write keys" className="m-0 list-none p-0">
              {active.map((k) => (
                <KeyRow
                  key={k.id}
                  k={k}
                  highlight={k.id === highlightId}
                  onRevoke={isOwner ? setTarget : undefined}
                />
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[13px] text-muted">No active write keys.</p>
          )}
          {revoked.length > 0 ? (
            <details className="mt-3 text-[13px]">
              <summary className="cursor-pointer font-semibold text-accent-ink">
                Revoked keys ({revoked.length})
              </summary>
              <ul role="list" aria-label="Revoked write keys" className="m-0 list-none p-0">
                {revoked.map((k) => (
                  <KeyRow key={k.id} k={k} highlight={false} />
                ))}
              </ul>
            </details>
          ) : null}
          {isOwner ? (
            createKeyOpen ? (
              <CreateKeyForm
                projectId={projectId}
                onClose={() => setCreateKeyOpen(false)}
                onCreated={created}
              />
            ) : (
              <div className="mt-3">
                <Button variant="secondary" onPress={() => setCreateKeyOpen(true)}>
                  New write key
                </Button>
              </div>
            )
          ) : null}
        </>
      )}
      <ConfirmDialog
        isOpen={target !== null}
        onClose={close}
        title={target ? `Revoke ${target.name}?` : ''}
        body="Apps using this key stop sending events within about a minute (the collector caches keys for 60 s). This can't be undone; create a new key instead."
        confirmLabel="Revoke key"
        isPending={revoke.isPending}
        error={error}
        onConfirm={confirm}
      />
    </Card>
  )
}
