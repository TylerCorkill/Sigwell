import type { LiveDOApi, LiveIngestSummary } from '@analytics/spec'
import { toLiveIngestEvent } from './live-summary'
import type { EventSink, SinkBatch } from './types'

/** Durable. One DO per project, named by project id (same naming as T14/T15/T17). */
export const liveDoSink: EventSink = {
  name: 'live-do',
  durable: true,
  async write(batch: SinkBatch, env: Env) {
    const summary: LiveIngestSummary = {
      projectId: batch.projectId,
      receivedAt: batch.receivedAtMs,
      day: batch.day,
      events: batch.rows.map(toLiveIngestEvent),
    }
    try {
      // env.LIVE_DO is DurableObjectNamespace<LiveDO>; LiveDO implements LiveDOApi (T14).
      const stub: Pick<LiveDOApi, 'ingest'> = env.LIVE_DO.get(
        env.LIVE_DO.idFromName(batch.projectId),
      )
      const res = await stub.ingest(batch.batchKey, batch.gzRows, summary)
      if (res.ok) return { ok: true as const, isNew: res.isNew }
      return { ok: false as const, code: res.code, retryAfterSec: 60 }
    } catch (error) {
      return { ok: false as const, code: 'unavailable' as const, retryAfterSec: 5, error }
    }
  },
}
