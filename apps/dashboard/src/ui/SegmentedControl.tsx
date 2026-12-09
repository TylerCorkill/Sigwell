import { ToggleButton, ToggleButtonGroup } from 'react-aria-components'

export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <ToggleButtonGroup
      aria-label={label}
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[value]}
      onSelectionChange={(keys) => {
        const k = [...keys][0]
        if (k !== undefined) onChange(String(k) as T)
      }}
      className="inline-flex gap-0.5 rounded-[9px] border border-line bg-surface p-[3px]"
    >
      {options.map((o) => (
        <ToggleButton
          key={o.value}
          id={o.value}
          className="min-h-[34px] min-w-[52px] cursor-pointer rounded-[7px] bg-transparent px-3 font-semibold text-ink selected:bg-ink selected:text-white"
        >
          {o.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  )
}
