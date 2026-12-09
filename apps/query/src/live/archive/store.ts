// The slice of R2 the archive alarm uses, so tests can swap in a failing fake.

export interface ArchiveStore {
  put(
    key: string,
    value: Uint8Array | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>
  head(key: string): Promise<unknown>
  get(key: string): Promise<{ text(): Promise<string> } | null>
}

export function r2Store(bucket: R2Bucket): ArchiveStore {
  return {
    put: (key, value, options) => bucket.put(key, value, options),
    head: (key) => bucket.head(key),
    get: (key) => bucket.get(key),
  }
}
