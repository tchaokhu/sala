// The board's geometry with bars in it, so nothing moves when the rooms land.

import { Bar } from '@/components/Skeleton'

export default function IncomingRoomsLoading() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3" aria-hidden>
        <div>
          <Bar className="h-8 w-56" />
          <Bar className="mt-2 h-4 w-80" />
        </div>
        <Bar className="h-9 w-52 rounded-lg" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6" aria-hidden>
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2">
            <Bar className="h-5 w-28" />
            <Bar className="h-3 w-40" />
            <Bar className="h-20 w-full rounded-xl" />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading the incoming rooms</span>
    </div>
  )
}
