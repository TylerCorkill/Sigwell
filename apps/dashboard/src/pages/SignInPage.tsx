import { SignIn } from '@clerk/clerk-react'
import { Logo } from '../ui/Logo'

export function SignInPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-page p-6">
      <div className="mb-6 flex items-center gap-3">
        <Logo size={40} />
        <span className="font-display text-[28px] font-bold">Pulse</span>
      </div>
      <SignIn routing="path" path="/sign-in" fallbackRedirectUrl="/" />
    </main>
  )
}
