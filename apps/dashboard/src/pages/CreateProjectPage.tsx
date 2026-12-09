import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FieldError, Input, Label, TextField } from 'react-aria-components'
import { useApi } from '../api/client'
import { queryKeys } from '../api/hooks'
import { Button } from '../ui/Button'
import { CenteredCard } from '../ui/CenteredCard'
import { ErrorBox } from '../ui/ErrorBox'
import { PageHeader } from '../ui/PageHeader'

export function validateProjectName(raw: string): string | null {
  const n = raw.trim()
  if (n.length < 1) return 'Enter a project name'
  if (n.length > 80) return 'Use 80 characters or fewer'
  return null
}

export function CreateProjectPage() {
  const api = useApi()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [touched, setTouched] = useState(false)
  const invalid = touched ? validateProjectName(name) : null

  const create = useMutation({
    mutationFn: (n: string) => api.createProject(n),
    onSuccess: async (project) => {
      qc.setQueryData(queryKeys.project(project.id), project)
      await qc.invalidateQueries({ queryKey: queryKeys.projects() })
      await navigate({
        to: '/p/$projectId/settings',
        params: { projectId: project.id },
        search: { range: '30d' },
      })
    },
  })

  return (
    <CenteredCard>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          setTouched(true)
          if (validateProjectName(name) === null) create.mutate(name.trim())
        }}
      >
        <PageHeader title="New project" />
        <TextField
          value={name}
          onChange={setName}
          onBlur={() => setTouched(true)}
          isInvalid={invalid !== null}
          maxLength={200}
          className="flex flex-col gap-1.5"
        >
          <Label className="text-[13px] font-semibold">Project name</Label>
          <Input className="min-h-10 rounded-[9px] border border-line bg-surface px-3 text-sm invalid:border-bad" />
          <FieldError className="text-[13px] text-bad">{invalid}</FieldError>
        </TextField>
        {create.isError ? <ErrorBox error={create.error} /> : null}
        <Button type="submit" variant="primary" isDisabled={create.isPending}>
          Create project
        </Button>
      </form>
    </CenteredCard>
  )
}
