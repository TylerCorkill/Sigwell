export function Spinner({ size = 24, label = 'Loading' }: { size?: 16 | 24 | 32; label?: string }) {
  return (
    <span role="status" className="inline-flex">
      <svg
        className="sigwell-spinner"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" stroke="#e4e4e0" strokeWidth="2" />
        <path d="M12 2a10 10 0 0 1 10 10" stroke="#257de0" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  )
}

export function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page">
      <Spinner size={32} />
    </div>
  )
}
