// T32: Clerk testing token setup (needs the Clerk dev instance keys). Without them the pipeline
// spec skips itself locally; in CI missing keys are an error.
import { clerkSetup } from '@clerk/testing/playwright'

export default async function globalSetup(): Promise<void> {
  const hasKeys = Boolean(process.env.CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY)
  if (!hasKeys) {
    if (process.env.CI)
      throw new Error('CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY are required in CI')
    process.env.E2E_NO_CLERK = '1'
    console.warn(
      '[e2e] no Clerk keys: v0-pipeline.spec.ts will be skipped (archive spec still runs)',
    )
    return
  }
  await clerkSetup()
}
