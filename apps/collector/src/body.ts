import { HttpError } from '@analytics/http'
import { MAX_BODY_BYTES } from './limits'

const tooLarge = (message: string) =>
  new HttpError({ status: 413, code: 'batch_too_large', message, retryable: true, split: true })
const malformed = (message: string) =>
  new HttpError({ status: 400, code: 'malformed_body', message, retryable: false })

async function readBounded(
  stream: ReadableStream<Uint8Array> | null,
  limitMessage: string,
): Promise<Uint8Array> {
  if (!stream) return new Uint8Array(0)
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {})
      throw tooLarge(limitMessage)
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.byteLength
  }
  return out
}

/** Reads the request body with a hard size cap (raw and decoded) and decodes it as UTF-8. */
export async function readBody(request: Request): Promise<{ text: string; bytes: number }> {
  const encoding = (request.headers.get('Content-Encoding') ?? 'identity').trim().toLowerCase()
  if (encoding !== 'gzip' && encoding !== 'identity' && encoding !== '') {
    throw malformed(`unsupported content-encoding ${encoding}`)
  }
  let bytes = await readBounded(
    request.body as ReadableStream<Uint8Array> | null,
    `body exceeds ${MAX_BODY_BYTES} bytes`,
  )
  if (encoding === 'gzip' && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      const decoded = new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'))
      bytes = await readBounded(decoded, `decoded body exceeds ${MAX_BODY_BYTES} bytes`)
    } catch (err) {
      if (err instanceof HttpError) throw err
      throw malformed('gzip body could not be decoded')
    }
  }
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes),
      bytes: bytes.length,
    }
  } catch {
    throw malformed('body is not valid UTF-8')
  }
}

/** Parses JSON regardless of Content-Type; the only 400 cases are here (doc 07 §2). */
export function parseBatchBody(text: string): { batch: unknown[]; [k: string]: unknown } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw malformed('body is not valid JSON')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw malformed('body is not a JSON object')
  }
  const obj = value as Record<string, unknown>
  if (!Array.isArray(obj.batch)) throw malformed('body has no batch array')
  return obj as { batch: unknown[] }
}
