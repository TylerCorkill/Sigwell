import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearHmacKeyCache, distinctIdHash } from '../src/sinks/ae-hash'

const SECRET = '00'.repeat(31) + 'de'
const OTHER = '00'.repeat(31) + 'ad'
const PROJECT = 'prj_01JDEV0000000000000000TEST'

const reference = (secret: string, id: string) =>
  'h1:' + createHmac('sha256', Buffer.from(secret, 'hex')).update(id).digest('hex').slice(0, 16)

beforeEach(() => clearHmacKeyCache())

describe('distinctIdHash', () => {
  it('matches Node createHmac, h1: prefix, 19 chars', async () => {
    const h = await distinctIdHash(PROJECT, SECRET, 'usr_8812')
    expect(h).toBe(reference(SECRET, 'usr_8812'))
    expect(h.startsWith('h1:')).toBe(true)
    expect(h).toHaveLength(19)
  })

  it('is stable per (secret, id) and differs per secret and per id', async () => {
    const a = await distinctIdHash(PROJECT, SECRET, 'usr_8812')
    expect(await distinctIdHash(PROJECT, SECRET, 'usr_8812')).toBe(a)
    expect(await distinctIdHash(PROJECT, OTHER, 'usr_8812')).not.toBe(a) // re-imports changed secret
    expect(await distinctIdHash(PROJECT, OTHER, 'usr_8812')).toBe(reference(OTHER, 'usr_8812'))
    expect(await distinctIdHash(PROJECT, OTHER, 'usr_8813')).not.toBe(
      await distinctIdHash(PROJECT, OTHER, 'usr_8812'),
    )
  })

  it('hashes the UTF-8 bytes of the id', async () => {
    expect(await distinctIdHash(PROJECT, SECRET, 'ünï-😀')).toBe(reference(SECRET, 'ünï-😀'))
  })

  it.each(['', 'ab', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'z'.repeat(64)])(
    'throws for malformed secret %j',
    async (bad) => {
      await expect(distinctIdHash(PROJECT, bad, 'x')).rejects.toThrow()
    },
  )

  it('recovers once the secret is fixed', async () => {
    await expect(distinctIdHash(PROJECT, 'bad', 'x')).rejects.toThrow()
    expect(await distinctIdHash(PROJECT, SECRET, 'x')).toBe(reference(SECRET, 'x'))
  })
})
