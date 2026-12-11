import { useEffect, useRef, useState } from 'react'
import { Button } from '../../ui/Button'

type State = 'idle' | 'copied' | 'failed'

/** Copies `text`; the label says "Copied" / "Copy failed" for 2 s. */
export function CopyButton({
  text,
  label = 'Copy',
  ariaLabel,
  className = '',
}: {
  text: string
  label?: string
  ariaLabel?: string
  className?: string
}) {
  const [state, setState] = useState<State>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  async function copy() {
    let next: State = 'copied'
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      next = 'failed'
    }
    setState(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setState('idle'), 2000)
  }

  return (
    <Button
      variant="secondary"
      // Only while idle: afterwards the name is the visible "Copied" / "Copy failed", so it is announced.
      aria-label={state === 'idle' ? ariaLabel : undefined}
      onPress={() => void copy()}
      className={`min-h-[30px] px-2.5 text-[12.5px] ${className}`}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    </Button>
  )
}
