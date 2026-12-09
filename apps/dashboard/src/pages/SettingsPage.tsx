import { useEffect, useRef, useState } from 'react'
import { useParams } from '@tanstack/react-router'
import { useProject } from '../api/hooks'
import { ErrorBox } from '../ui/ErrorBox'
import { PageHeader } from '../ui/PageHeader'
import { Spinner } from '../ui/Spinner'
import { CopyButton } from './settings/CopyButton'
import { KeysCard } from './settings/KeysCard'
import { MembersCard } from './settings/MembersCard'
import { SnippetCard } from './settings/SnippetCard'

export function SettingsPage() {
  const { projectId } = useParams({ strict: false }) as { projectId: string }
  const project = useProject(projectId)
  const [createKeyOpen, setCreateKeyOpen] = useState(false)
  const keysRef = useRef<HTMLDivElement>(null)

  // Opened from the snippet card's empty state: bring the Write keys card into view.
  useEffect(() => {
    if (createKeyOpen) keysRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [createKeyOpen])

  if (project.isPending) {
    return (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    )
  }
  if (project.isError) {
    return <ErrorBox error={project.error} onRetry={() => void project.refetch()} />
  }
  const isOwner = project.data.role === 'owner'

  return (
    <>
      <PageHeader
        title="Members & keys"
        sub={
          <>
            {project.data.name} · <span className="font-mono">{projectId}</span>{' '}
            <CopyButton text={projectId} ariaLabel="Copy project id" className="min-h-6 px-1.5" /> ·
            People sign in with GitHub or Google; SDKs send events with a write key.
          </>
        }
      />
      {isOwner ? null : (
        <p className="m-0 text-[13px] text-muted">
          You&apos;re a viewer. Ask an owner to add people or manage keys.
        </p>
      )}
      <div className="grid grid-cols-1 items-start gap-4 min-[1060px]:grid-cols-2">
        <MembersCard projectId={projectId} isOwner={isOwner} />
        <div ref={keysRef}>
          <KeysCard
            projectId={projectId}
            isOwner={isOwner}
            createKeyOpen={createKeyOpen}
            setCreateKeyOpen={setCreateKeyOpen}
          />
        </div>
        <div className="min-[1060px]:col-span-2">
          <SnippetCard
            projectId={projectId}
            isOwner={isOwner}
            onCreateKey={() => setCreateKeyOpen(true)}
          />
        </div>
      </div>
    </>
  )
}
