export function Skeleton({ rows }: { rows: number }) {
  return (
    <div aria-hidden="true" data-testid="skeleton" className="flex flex-col gap-3 py-1">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-9 rounded-md bg-[#ecece8]" />
      ))}
    </div>
  )
}
