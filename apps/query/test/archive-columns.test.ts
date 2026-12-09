import { describe, expect, it } from 'vitest'
import { schemas } from '@analytics/spec'
import { COLUMNS, type Column } from '../src/live/archive/columns'

interface ObjectSchema {
  properties?: Record<string, ObjectSchema>
}

/** Every declared property of the row, `ingest`, `ingest.geo`, `enriched` and its sub-objects. */
function missing(schema: ObjectSchema, columns: Column[], path: string): string[] {
  const out: string[] = []
  for (const [name, sub] of Object.entries(schema.properties ?? {})) {
    const col = columns.find((c) => c.name === name)
    const here = path === '' ? name : `${path}.${name}`
    if (!col) {
      out.push(here)
      continue
    }
    if (sub.properties && Object.keys(sub.properties).length > 0) {
      // JSON columns (context, ...) hold a whole object as text; only real structs are walked.
      if (col.type === 'struct') out.push(...missing(sub, col.fields, here))
      else if (col.type !== 'json')
        out.push(`${here} (declared as an object, mapped as ${col.type})`)
    }
  }
  return out
}

describe('columns.ts', () => {
  it('covers every StoredEvent schema property', () => {
    expect(missing(schemas.StoredEventV1 as unknown as ObjectSchema, COLUMNS, '')).toEqual([])
  })

  it('reports a schema property that has no column', () => {
    const schema = schemas.StoredEventV1 as unknown as ObjectSchema
    const withoutIngest = COLUMNS.filter((c) => c.name !== 'sentAt')
    expect(missing(schema, withoutIngest, '')).toEqual(['sentAt'])
  })

  it('has unique column names at every level', () => {
    const check = (cols: Column[]) => {
      expect(new Set(cols.map((c) => c.name)).size).toBe(cols.length)
      for (const c of cols) if (c.type === 'struct') check(c.fields)
    }
    check(COLUMNS)
  })
})
