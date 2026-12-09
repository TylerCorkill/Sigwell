import { createContext, useContext, useSyncExternalStore } from 'react'
import type { ChartDataStore, ColumnsData } from './types'

/**
 * Provided by `<Chart>` to its `children` (T26's hidden table, tooltip and legend): the last `data` prop plus every
 * point added through `ChartHandle.append`, trimmed to the x window. A stable object: subscribe for changes.
 */
export const ChartDataContext = createContext<ChartDataStore | null>(null)

const NONE: ChartDataStore = { get: () => null, subscribe: () => () => {} }

/** Current columns of the enclosing `<Chart>` (re-renders on `data` changes and appends); `null` outside a chart. */
export function useChartColumns(): ColumnsData | null {
  const store = useContext(ChartDataContext) ?? NONE
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}
