import { Navigate } from '@tanstack/react-router'
import { useProjects } from '../api/hooks'
import { CenteredCard } from '../ui/CenteredCard'
import { ErrorBox } from '../ui/ErrorBox'
import { Spinner } from '../ui/Spinner'

const LAST_PROJECT_KEY = 'pulse.lastProject'

function lastProject(): string | null {
  try {
    return localStorage.getItem(LAST_PROJECT_KEY)
  } catch {
    return null
  }
}

export function HomeRedirect() {
  const projects = useProjects()
  if (projects.isPending) {
    return (
      <CenteredCard>
        <div className="flex justify-center">
          <Spinner />
        </div>
      </CenteredCard>
    )
  }
  if (projects.isError) {
    return (
      <CenteredCard>
        <ErrorBox error={projects.error} onRetry={() => void projects.refetch()} />
      </CenteredCard>
    )
  }
  const list = projects.data
  if (list.length === 0) return <Navigate to="/projects/new" replace />
  const last = lastProject()
  const target = list.find((p) => p.id === last) ?? list[0]!
  return (
    <Navigate
      to="/p/$projectId/overview"
      params={{ projectId: target.id }}
      search={{ range: '30d' }}
      replace
    />
  )
}
