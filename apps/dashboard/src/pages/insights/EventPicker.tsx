import { useState } from 'react'
import {
  Button as AriaButton,
  ComboBox,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
} from 'react-aria-components'
import { useColor } from '../../theme'
import { ErrorBox } from '../../ui/ErrorBox'
import { Spinner } from '../../ui/Spinner'
import { MAX_EVENTS } from './search'

export interface EventPickerProps {
  events: string[]
  /** Chips after the first are dimmed while a breakdown is set (it uses the first event only). */
  dimExtra: boolean
  /** Event list from `useEventNames`. */
  names: {
    data?: string[]
    isPending: boolean
    isError: boolean
    error: Error | null
    refetch: () => void
  }
  /** True while the default event is still being picked (no chips yet). */
  resolving: boolean
  onChange: (next: string[]) => void
}

function Chip({
  name,
  dim,
  removable,
  onRemove,
}: {
  name: string
  dim: boolean
  removable: boolean
  onRemove: () => void
}) {
  const color = useColor()
  return (
    <span
      data-testid="event-chip"
      className={`inline-flex min-h-9 items-center gap-2 rounded-lg border border-line bg-[#f7f7f5] pl-2.5 ${removable ? 'pr-1' : 'pr-2.5'} ${dim ? 'opacity-60' : ''}`}
    >
      <span
        aria-hidden="true"
        className="inline-block size-2 shrink-0 rounded-full"
        style={{ background: color(name, 'event') }}
      />
      <span className="font-mono text-[13px] text-ink">{name}</span>
      {removable ? (
        <AriaButton
          aria-label={`Remove ${name}`}
          onPress={onRemove}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-base leading-none text-muted hover:bg-line"
        >
          <span aria-hidden="true">×</span>
        </AriaButton>
      ) : null}
    </span>
  )
}

function AddEvent({
  events,
  names,
  onAdd,
}: Pick<EventPickerProps, 'events' | 'names'> & { onAdd: (n: string) => void }) {
  const [adding, setAdding] = useState(false)
  const full = events.length >= MAX_EVENTS
  const options = (names.data ?? []).filter((n) => !events.includes(n))

  if (!adding) {
    return (
      <span title={full ? `Up to ${MAX_EVENTS} events` : undefined}>
        <AriaButton
          isDisabled={full}
          onPress={() => setAdding(true)}
          className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-[#c9c9c4] bg-transparent px-3 text-[13px] font-semibold text-accent-ink disabled:cursor-default disabled:opacity-50"
        >
          + Event
          {names.isPending ? <Spinner size={16} label="Loading events" /> : null}
        </AriaButton>
      </span>
    )
  }

  return (
    <ComboBox
      aria-label="Add event"
      autoFocus
      menuTrigger="focus"
      allowsEmptyCollection
      onOpenChange={(open) => {
        if (!open) setAdding(false)
      }}
      onSelectionChange={(key) => {
        if (key !== null) onAdd(String(key))
        setAdding(false)
      }}
      className="inline-block"
    >
      <Input
        placeholder="Search events…"
        className="min-h-9 w-60 rounded-lg border border-[#c9c9c4] bg-surface px-3 font-mono text-[13px] text-ink"
      />
      <Popover className="w-60 rounded-lg border border-line bg-surface p-1 shadow-lg">
        {names.isError ? (
          <div className="p-2">
            <ErrorBox
              title="Couldn't load events"
              error={names.error ?? new Error('Request failed')}
              onRetry={names.refetch}
            />
          </div>
        ) : (
          <ListBox
            items={options.map((n) => ({ id: n }))}
            className="max-h-72 overflow-auto outline-none"
            renderEmptyState={() => (
              <div className="px-3 py-2 text-[13px] text-muted">
                {names.isPending ? 'Loading…' : 'No other events'}
              </div>
            )}
          >
            {(item) => (
              <ListBoxItem
                id={item.id}
                textValue={item.id}
                className="cursor-pointer rounded-md px-3 py-2 font-mono text-[13px] text-ink outline-none focused:bg-accent-wash"
              >
                {item.id}
              </ListBoxItem>
            )}
          </ListBox>
        )}
      </Popover>
    </ComboBox>
  )
}

/** §2: "Events" row: chips + the "+ Event" combo box. */
export function EventPicker({ events, dimExtra, names, resolving, onChange }: EventPickerProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-[72px] shrink-0 text-[13px] font-semibold text-muted">Events</span>
      {resolving ? (
        <Spinner size={16} label="Loading events" />
      ) : (
        <>
          {events.map((name, i) => (
            <Chip
              key={name}
              name={name}
              dim={dimExtra && i > 0}
              removable={events.length > 1}
              onRemove={() => onChange(events.filter((n) => n !== name))}
            />
          ))}
          <AddEvent events={events} names={names} onAdd={(n) => onChange([...events, n])} />
        </>
      )}
    </div>
  )
}
