import type { EventSink, SinkBatch } from './types'

export const incomingKey = (projectId: string, day: string, hex: string) =>
  `incoming/project_id=${projectId}/dt=${day}/${hex}.ndjson.gz`
export const rejectedKey = (projectId: string, day: string, hex: string) =>
  `rejected/project_id=${projectId}/dt=${day}/${hex}.ndjson.gz`

/** One JSON line per record, trailing newline; '' when there are none. */
export function toNdjson(records: unknown[]): string {
  return records.length === 0 ? '' : records.map((r) => JSON.stringify(r)).join('\n') + '\n'
}

export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** Carried in SinkResult.error so the pipeline can log which object failed (never put in a response). */
export class R2PutError extends Error {
  object: 'incoming' | 'rejected'
  constructor(object: 'incoming' | 'rejected', cause: unknown) {
    super(`r2 put ${object} failed: ${String(cause)}`)
    this.object = object
  }
}

/** Durable. incoming/ is always written (even for 0 rows); rejected/ only when something was quarantined. */
export const r2Sink: EventSink = {
  name: 'r2',
  durable: true,
  async write(batch: SinkBatch, env: Env) {
    const options = (n: number) => ({
      httpMetadata: { contentType: 'application/gzip' },
      customMetadata: {
        projectId: batch.projectId,
        events: String(n),
        collectorVersion: env.COLLECTOR_VERSION,
        batchKey: batch.batchKey,
      },
    })
    const put = async (
      object: 'incoming' | 'rejected',
      key: string,
      body: Uint8Array,
      n: number,
    ) => {
      try {
        await env.EVENTS_BUCKET.put(key, body, options(n))
      } catch (cause) {
        throw new R2PutError(object, cause)
      }
    }
    try {
      const puts = [
        put(
          'incoming',
          incomingKey(batch.projectId, batch.day, batch.hex),
          batch.gzRows,
          batch.rows.length,
        ),
      ]
      if (batch.quarantined.length > 0) {
        puts.push(
          gzipText(toNdjson(batch.quarantined)).then((gz) =>
            put(
              'rejected',
              rejectedKey(batch.projectId, batch.day, batch.hex),
              gz,
              batch.quarantined.length,
            ),
          ),
        )
      }
      await Promise.all(puts)
      return { ok: true as const }
    } catch (error) {
      return { ok: false as const, code: 'unavailable' as const, retryAfterSec: 5, error }
    }
  },
}
