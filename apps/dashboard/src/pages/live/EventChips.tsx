import { ToggleButton } from 'react-aria-components'
import { useColor } from '../../theme'
import { MAX_HIDDEN } from './format'

export function EventChips({
  names,
  hidden,
  onToggle,
  onShowAll,
}: {
  names: string[]
  hidden: readonly string[]
  onToggle: (name: string, on: boolean) => void
  onShowAll: () => void
}) {
  const color = useColor()
  const hiddenSet = new Set(hidden)
  const atLimit = hiddenSet.size >= MAX_HIDDEN
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Filter events" className="flex flex-wrap items-center gap-2">
        {names.map((name) => {
          const on = !hiddenSet.has(name)
          const disabled = on && atLimit
          return (
            <ToggleButton
              key={name}
              isSelected={on}
              isDisabled={disabled}
              onChange={(next) => onToggle(name, next)}
              className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-full px-3 font-mono text-[13px] disabled:cursor-not-allowed disabled:opacity-50 ${
                on
                  ? 'border border-solid border-[#c9c9c4] bg-white text-ink'
                  : 'border border-dashed border-[#c9c9c4] bg-transparent text-[#8a8d93] line-through'
              }`}
            >
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ background: color(name, 'event') }}
              />
              <span {...(disabled ? { title: `You can hide up to ${MAX_HIDDEN} events` } : {})}>
                {name}
              </span>
            </ToggleButton>
          )
        })}
      </div>
      {hidden.length > 0 ? (
        <button
          type="button"
          onClick={onShowAll}
          className="min-h-9 cursor-pointer rounded-md bg-transparent px-2 text-[13px] font-semibold text-accent-ink hover:underline"
        >
          Show all
        </button>
      ) : null}
    </div>
  )
}
