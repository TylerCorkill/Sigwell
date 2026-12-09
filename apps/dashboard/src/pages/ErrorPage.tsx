import { useRouter } from '@tanstack/react-router'
import { ErrorBox } from '../ui/ErrorBox'
import { PageHeader } from '../ui/PageHeader'

/** API errors inside the router (CrashPage is the render-crash fallback). */
export function ErrorPage({ error }: { error: Error }) {
  const router = useRouter()
  return (
    <>
      <PageHeader title="Couldn't load this page" />
      <ErrorBox error={error} onRetry={() => void router.invalidate()} />
    </>
  )
}
