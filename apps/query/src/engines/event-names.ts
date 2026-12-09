// Event-name listing (T19 §7): top 500 event names by 30-day volume from Analytics Engine.
import { runAeSql } from './ae'

/** `projectId` is already validated by T17's PROJECT_ID_RE, so it is safe to inline. */
export function eventNamesSql(dataset: string, projectId: string, nowMs: number): string {
  const sinceSec = Math.floor(nowMs / 1000) - 31 * 86400
  const sinceMs = nowMs - 30 * 86_400_000
  return [
    'SELECT',
    '  blob1 AS event,',
    '  SUM(_sample_interval * double4) AS n',
    `FROM ${dataset}`,
    `WHERE index1 = '${projectId}'`,
    '  AND double5 = 1',
    `  AND timestamp >= toDateTime(${sinceSec})`,
    `  AND double1 >= ${sinceMs}`,
    'GROUP BY event',
    'ORDER BY n DESC, event ASC',
    'LIMIT 500',
  ].join('\n')
}

export async function fetchEventNames(
  env: Pick<Env, 'CF_ACCOUNT_ID' | 'CF_AE_API_TOKEN' | 'AE_DATASET'>,
  projectId: string,
  nowMs: number,
): Promise<string[]> {
  const { data } = await runAeSql(env, eventNamesSql(env.AE_DATASET, projectId, nowMs))
  const out: string[] = []
  for (const r of data) {
    const e = (r as { event?: unknown } | null)?.event
    if (typeof e === 'string' && e !== '') out.push(e)
  }
  return out.slice(0, 500)
}
