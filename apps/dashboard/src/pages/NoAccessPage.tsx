import { useNavigate } from '@tanstack/react-router'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'

export function NoAccessPage() {
  const navigate = useNavigate()
  return (
    <EmptyState
      title="No access"
      body="You don't have access to this project, or it doesn't exist."
      action={
        <Button variant="primary" onPress={() => void navigate({ to: '/' })}>
          Go to my projects
        </Button>
      }
    />
  )
}
