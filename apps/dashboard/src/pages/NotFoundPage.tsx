import { Link } from '@tanstack/react-router'
import { CenteredCard } from '../ui/CenteredCard'
import { PageHeader } from '../ui/PageHeader'

export function NotFoundPage() {
  return (
    <CenteredCard>
      <PageHeader title="Page not found" />
      <p className="mb-0 mt-3">
        <Link to="/" className="font-semibold text-accent-ink underline">
          Go to my projects
        </Link>
      </p>
    </CenteredCard>
  )
}
