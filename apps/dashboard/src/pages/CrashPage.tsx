import { Button } from '../ui/Button'
import { PageHeader } from '../ui/PageHeader'

/** Sentry boundary fallback. No sidebar, no router, no Clerk, no API calls. */
export function CrashPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-[480px] flex-col justify-center gap-4 p-8">
      <PageHeader title="Something broke" />
      <p className="m-0 text-sm text-muted">The error was reported. Reload the page to continue.</p>
      <div>
        <Button variant="primary" onPress={() => location.reload()}>
          Reload page
        </Button>
      </div>
    </main>
  )
}
