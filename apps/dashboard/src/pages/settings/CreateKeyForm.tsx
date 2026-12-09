import { useEffect, useRef, useState } from 'react'
import { Input, Label, Radio, RadioGroup, Text, TextField } from 'react-aria-components'
import { useCreateKey } from '../../api/hooks'
import type { KeyEnvironment, WriteKey } from '../../api/types'
import { Button } from '../../ui/Button'
import { Spinner } from '../../ui/Spinner'
import { InlineError } from './ConfirmDialog'
import { genericError, isApiError, type ErrorText } from './errors'

const ENVIRONMENTS: { value: KeyEnvironment; label: string }[] = [
  { value: 'production', label: 'Production' },
  { value: 'staging', label: 'Staging' },
  { value: 'development', label: 'Development' },
]

const NAME_ERROR = 'Name must be 1–80 characters.'

export function CreateKeyForm({
  projectId,
  onClose,
  onCreated,
}: {
  projectId: string
  onClose: () => void
  onCreated: (key: WriteKey) => void
}) {
  const create = useCreateKey(projectId)
  const [name, setName] = useState('')
  const [environment, setEnvironment] = useState<KeyEnvironment>('production')
  const [error, setError] = useState<ErrorText | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  function submit() {
    const trimmed = name.trim()
    if (trimmed.length < 1 || trimmed.length > 80) {
      setError({ message: NAME_ERROR })
      return
    }
    setError(null)
    create.mutate(
      { name: trimmed, environment },
      {
        onSuccess: (key) => onCreated(key),
        onError: (e) => {
          if (isApiError(e, 409, 'key_limit')) {
            setError({
              message: 'This project already has 20 active write keys. Revoke one first.',
            })
          } else if (isApiError(e, 400, 'invalid_body')) {
            setError({ message: NAME_ERROR })
          } else {
            setError(genericError(e))
          }
        },
      },
    )
  }

  return (
    <form
      aria-label="New write key"
      className="mt-3 flex flex-col gap-3 rounded-[10px] border border-line bg-page p-3.5"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <TextField value={name} onChange={setName} className="flex flex-col gap-1.5" isRequired>
        <Label className="text-[13px] font-semibold">Name</Label>
        <Input
          ref={input}
          maxLength={200}
          placeholder="Website, iOS app…"
          className="min-h-10 rounded-[9px] border border-line bg-surface px-3 text-sm"
        />
      </TextField>
      <RadioGroup
        value={environment}
        onChange={(v) => setEnvironment(v as KeyEnvironment)}
        className="flex flex-col gap-1.5"
      >
        <Label className="text-[13px] font-semibold">Environment</Label>
        <div className="flex flex-wrap gap-4">
          {ENVIRONMENTS.map((o) => (
            <Radio
              key={o.value}
              value={o.value}
              className="flex min-h-9 cursor-pointer items-center gap-2 text-sm"
            >
              {({ isSelected }) => (
                <>
                  <span
                    aria-hidden="true"
                    className={`size-4 rounded-full border-2 ${isSelected ? 'border-accent bg-accent shadow-[inset_0_0_0_2px_white]' : 'border-line bg-surface'}`}
                  />
                  {o.label}
                </>
              )}
            </Radio>
          ))}
        </div>
        <Text slot="description" className="text-xs text-muted">
          Production keys start <span className="font-mono">wk_live_</span>, others{' '}
          <span className="font-mono">wk_test_</span>.
        </Text>
      </RadioGroup>
      {error ? <InlineError error={error} /> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" isDisabled={create.isPending} className="gap-1.5">
          {create.isPending ? <Spinner size={16} label="Creating" /> : null}
          Create key
        </Button>
        <Button variant="secondary" onPress={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
