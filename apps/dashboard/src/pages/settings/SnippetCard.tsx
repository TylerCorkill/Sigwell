import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { npmSnippet, scriptTagSnippet } from '@analytics/sdk-web/snippet'
import {
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Button as AriaButton,
} from 'react-aria-components'
import { useKeys } from '../../api/hooks'
import type { WriteKey } from '../../api/types'
import { Button } from '../../ui/Button'
import { Card } from '../../ui/Card'
import { EmptyState } from '../../ui/EmptyState'
import { ErrorBox } from '../../ui/ErrorBox'
import { CopyButton } from './CopyButton'
import { splitKeys } from './KeysCard'
import { Skeleton } from './Skeleton'

/** `VITE_INGEST_HOST` without trailing slashes; '' when unset. */
export function ingestHost(): string {
  const raw = (import.meta.env.VITE_INGEST_HOST as string | undefined) ?? ''
  return raw.trim().replace(/\/+$/, '')
}

/** Newest active production key, else the newest active key (server order is newest first). */
export function defaultKey(active: WriteKey[]): WriteKey | undefined {
  return active.find((k) => k.environment === 'production') ?? active[0]
}

function Snippet({ text }: { text: string }) {
  return (
    <div className="mt-2">
      <div className="mb-1.5 flex justify-end">
        <CopyButton text={text} label="Copy snippet" />
      </div>
      <pre
        tabIndex={0}
        className="m-0 overflow-x-auto rounded-lg bg-[#17181a] px-3.5 py-3 font-mono text-[12.5px] leading-[1.55] text-[#e8e8e4]"
      >
        {text}
      </pre>
    </div>
  )
}

const TAB =
  'cursor-pointer border-b-2 border-transparent px-3 py-2 text-[13px] font-semibold text-muted selected:border-accent selected:text-ink'

export function SnippetCard({
  projectId,
  isOwner,
  onCreateKey,
}: {
  projectId: string
  isOwner: boolean
  onCreateKey: () => void
}) {
  const keys = useKeys(projectId)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const host = ingestHost()

  let body: React.ReactNode
  if (keys.isPending) {
    body = <Skeleton rows={2} />
  } else if (keys.isError) {
    body = <ErrorBox error={keys.error} onRetry={() => void keys.refetch()} />
  } else if (host === '') {
    body = (
      <ErrorBox
        title="Ingest host not configured"
        error={new Error('Set VITE_INGEST_HOST for this build (see apps/dashboard/README.md).')}
      />
    )
  } else {
    const { active } = splitKeys(keys.data)
    // An explicit choice sticks only while that key is still active.
    const chosen = active.find((k) => k.id === selectedId) ?? defaultKey(active)
    if (!chosen) {
      body = (
        <EmptyState
          title="No active write key"
          body="Create a write key to get an install snippet."
          action={
            isOwner ? (
              <Button variant="secondary" onPress={onCreateKey}>
                New write key
              </Button>
            ) : undefined
          }
        />
      )
    } else {
      const npm = npmSnippet({ writeKey: chosen.key, host })
      const script = scriptTagSnippet({
        writeKey: chosen.key,
        host,
        scriptUrl: `${location.origin}/sdk/${SDK_SCRIPT_FILE}`,
      })
      body = (
        <>
          {active.length > 1 ? (
            <Select
              selectedKey={chosen.id}
              onSelectionChange={(k) => setSelectedId(String(k))}
              className="mb-3 flex max-w-[320px] flex-col gap-1.5"
            >
              <Label className="text-[13px] font-semibold">Write key</Label>
              <AriaButton className="flex min-h-10 cursor-pointer items-center justify-between gap-2 rounded-[9px] border border-line bg-surface px-3 text-sm">
                <SelectValue />
                <span aria-hidden="true">▾</span>
              </AriaButton>
              <Popover className="w-(--trigger-width) rounded-[9px] border border-line bg-surface shadow-lg">
                <ListBox className="max-h-60 overflow-auto p-1 outline-none">
                  {active.map((k) => (
                    <ListBoxItem
                      key={k.id}
                      id={k.id}
                      textValue={`${k.name} · ${k.environment}`}
                      className="cursor-pointer rounded-md px-2.5 py-2 text-sm outline-none focused:bg-accent-wash selected:font-semibold"
                    >
                      {k.name} · {k.environment}
                    </ListBoxItem>
                  ))}
                </ListBox>
              </Popover>
            </Select>
          ) : null}
          <Tabs>
            <TabList aria-label="Install method" className="flex gap-1 border-b border-line">
              <Tab id="npm" className={TAB}>
                npm
              </Tab>
              <Tab id="script" className={TAB}>
                Script tag
              </Tab>
            </TabList>
            <TabPanel id="npm">
              <Snippet text={npm} />
            </TabPanel>
            <TabPanel id="script">
              <Snippet text={script} />
            </TabPanel>
          </Tabs>
        </>
      )
    }
  }

  return (
    <Card title="Install the SDK">
      {body}
      <div className="mt-3 text-[13px] text-muted">
        {host !== '' ? (
          <p className="m-0">
            Any Segment-compatible SDK also works: point it at{' '}
            <span className="font-mono">{host}</span>.
          </p>
        ) : null}
        <p className="m-0 mt-1">
          Events show up on the{' '}
          <Link
            to={'/p/$projectId/live' as never}
            params={{ projectId } as never}
            search={((prev: { range?: string }) => ({ range: prev.range })) as never}
            className="text-accent-ink underline underline-offset-2"
          >
            Live events
          </Link>{' '}
          page within about 10 seconds (the SDK sends in batches).
        </p>
      </div>
    </Card>
  )
}
