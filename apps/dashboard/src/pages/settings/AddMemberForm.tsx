import { useEffect, useRef, useState } from 'react'
import { FieldError, Form, Input, Label, TextField } from 'react-aria-components'
import { useAddMember } from '../../api/hooks'
import { ApiError } from '../../api/http'
import { Button } from '../../ui/Button'
import { Spinner } from '../../ui/Spinner'
import { genericError } from './errors'

export function AddMemberForm({ projectId }: { projectId: string }) {
  const add = useAddMember(projectId)
  const [email, setEmail] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  function submit() {
    const typed = email.trim()
    setFieldError(null)
    setDone(null)
    add.mutate(typed, {
      onSuccess: (member) => {
        setEmail('')
        setDone(`Added ${member.email ?? typed} as a viewer.`)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setDone(null), 4000)
      },
      onError: (e) => {
        if (e instanceof ApiError && e.status === 404 && e.code === 'user_not_found') {
          setFieldError(e.message)
        } else if (e instanceof ApiError && e.status === 409 && e.code === 'already_member') {
          setFieldError(`${typed} is already a member.`)
        } else if (e instanceof ApiError && e.status === 400 && e.code === 'invalid_body') {
          setFieldError('Enter a valid email address.')
        } else {
          const g = genericError(e)
          setFieldError(g.requestId ? `${g.message} Request id: ${g.requestId}` : g.message)
        }
      },
    })
  }

  return (
    <Form
      className="mt-3 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <TextField
        type="email"
        value={email}
        onChange={(v) => {
          setEmail(v)
          setFieldError(null)
        }}
        isRequired
        minLength={3}
        maxLength={254}
        autoComplete="off"
        isInvalid={fieldError !== null ? true : undefined}
        className="flex flex-col gap-1.5"
      >
        <Label className="text-[13px] font-semibold">Add a member by email</Label>
        <div className="flex flex-wrap gap-2">
          <Input className="min-h-10 min-w-0 flex-1 rounded-[9px] border border-line bg-surface px-3 text-sm invalid:border-bad" />
          <Button type="submit" variant="primary" isDisabled={add.isPending} className="gap-1.5">
            {add.isPending ? <Spinner size={16} label="Adding" /> : null}
            Add as viewer
          </Button>
        </div>
        <FieldError className="text-[13px] text-bad">{fieldError}</FieldError>
      </TextField>
      <p className="m-0 text-xs text-muted">
        They must have signed in to Sigwell once. Members are added as viewers.
      </p>
      {done ? (
        <p role="status" className="m-0 text-xs text-good">
          {done}
        </p>
      ) : null}
    </Form>
  )
}
