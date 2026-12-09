// No imports on purpose: used from an async vi.mock factory (importing the router here would deadlock).
/** The Clerk `useAuth().userId` used by the tests (set by `mountSettings`). */
export function setClerkUser(userId: string): void {
  ;(globalThis as { __clerkUserId?: string }).__clerkUserId = userId
}

/** Factory for `vi.mock('@clerk/clerk-react', ...)` in each test file. */
export function clerkMock() {
  return {
    SignIn: () => null,
    UserButton: () => null,
    useUser: () => ({ user: { fullName: 'Ada', externalAccounts: [] } }),
    useAuth: () => ({ userId: (globalThis as { __clerkUserId?: string }).__clerkUserId }),
  }
}
