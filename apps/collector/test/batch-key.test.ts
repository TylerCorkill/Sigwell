import { describe, expect, it } from 'vitest'
import { computeBatchKey } from '../src/sinks/batch-key'
import wire01 from '../../../packages/spec/examples/wire/01-web-batch.json'
import wire02 from '../../../packages/spec/examples/wire/02-server-batch.json'

const ids = (w: { batch: { messageId: string }[] }) => w.batch.map((e) => e.messageId)

describe('computeBatchKey', () => {
  it('matches the wire/01 test vector (200-partial.json)', async () => {
    const r = await computeBatchKey(ids(wire01))
    expect(r.key).toBe('sha256:a52688aeb24a817f29b08c5c7fb3acc359102b40de793d71ac2eea3f11aae957')
    expect(r.hex).toBe('a52688aeb24a817f29b08c5c7fb3acc359102b40de793d71ac2eea3f11aae957')
  })

  it('matches the wire/02 test vector (stored/05)', async () => {
    const r = await computeBatchKey(ids(wire02))
    expect(r.key).toBe('sha256:e1d4d9f02ea26b46467ec922cb3e37fc1fbf0718b588cccce5c4d167a75b787c')
  })

  it('is order independent, keeps duplicates, does not mutate input', async () => {
    const a = ['b', 'a', 'c']
    const k1 = await computeBatchKey(a)
    expect(a).toEqual(['b', 'a', 'c'])
    expect((await computeBatchKey(['c', 'b', 'a'])).key).toBe(k1.key)
    expect((await computeBatchKey(['a', 'a', 'b', 'c'])).key).not.toBe(k1.key)
  })

  it('empty list hashes the empty string', async () => {
    expect((await computeBatchKey([])).hex).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
  })
})
