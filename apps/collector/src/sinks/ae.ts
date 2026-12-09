import type { EventSink } from './types'

/** No-op placeholder. T12 writes the Analytics Engine data points here. */
export const aeSink: EventSink = {
  name: 'ae',
  durable: false,
  async write() {
    return { ok: true as const }
  },
}
