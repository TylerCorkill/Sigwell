import { generateKeyPairSync, createPublicKey } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  frontendApiFromPk,
  jwkToPem,
  loadSettings,
  pagesSubdomain,
  parseEnv,
  patchWrangler,
  pemToOneLine,
  readTomlVar,
  repoPath,
  seedWriteKey,
  upsertEnv,
} from './lib.mjs'

describe('upsertEnv', () => {
  it('replaces the first value, keeps comments and order', () => {
    const text = '# comment\nA=1\nB=\n# B=old\nC=3\n'
    expect(upsertEnv(text, 'B', 'two')).toBe('# comment\nA=1\nB=two\n# B=old\nC=3\n')
  })
  it('appends a missing key and handles an empty file', () => {
    expect(upsertEnv('A=1\n', 'B', '2')).toBe('A=1\nB=2\n')
    expect(upsertEnv('', 'A', '1')).toBe('A=1\n')
  })
  it('drops later duplicates', () => {
    expect(upsertEnv('A=1\nA=2\n', 'A', '3')).toBe('A=3\n')
  })
  it('round-trips with parseEnv', () => {
    const text = upsertEnv(upsertEnv('', 'X', 'a=b'), 'Y', '')
    expect(Object.fromEntries(parseEnv(text))).toEqual({ X: 'a=b', Y: '' })
  })
})

describe('PEM helpers', () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const pem = publicKey.export({ type: 'spki', format: 'pem' })

  it('pemToOneLine matches the format CI writes (each line break as \\n, trailing \\n)', () => {
    // .github/workflows/ci.yml: "${CLERK_JWT_KEY//$'\n'/\\n}" on a PEM ending in a newline
    const ci = pem.replaceAll('\n', '\\n')
    expect(pemToOneLine(pem)).toBe(ci)
    expect(pemToOneLine(pem.trimEnd())).toBe(ci)
    expect(pemToOneLine(pem)).not.toContain('\n')
  })

  it('jwkToPem round-trips an RSA key', () => {
    const jwk = publicKey.export({ format: 'jwk' })
    const out = jwkToPem({ ...jwk, kid: 'ins_x', alg: 'RS256', use: 'sig' })
    expect(out).toBe(pem)
    expect(createPublicKey(out).asymmetricKeyType).toBe('rsa')
  })
})

describe('frontendApiFromPk', () => {
  it('decodes the Frontend API host', () => {
    const pk = 'pk_test_' + Buffer.from('happy-cat-12.clerk.accounts.dev$').toString('base64')
    expect(frontendApiFromPk(pk)).toBe('happy-cat-12.clerk.accounts.dev')
  })
  it('rejects anything else', () => {
    expect(frontendApiFromPk('sk_test_abc')).toBeNull()
    expect(frontendApiFromPk(undefined)).toBeNull()
  })
})

describe('readTomlVar', () => {
  it('reads a key from the named section only', () => {
    const toml = '[vars]\nK = "dev"\n\n[env.preview.vars]\nK = "prev" # note\n'
    expect(readTomlVar(toml, 'vars', 'K')).toBe('dev')
    expect(readTomlVar(toml, 'env.preview.vars', 'K')).toBe('prev')
    expect(readTomlVar(toml, 'env.production.vars', 'K')).toBeNull()
  })
})

// Frozen copies of both configs as they were before `pnpm infra:cloudflare` filled them (8d122db),
// so these tests don't depend on the live, already-filled files.
describe('patchWrangler on the placeholder configs', () => {
  const opts = {
    domain: 'pulse.test',
    accountId: 'a'.repeat(32),
    d1: {
      preview: '11111111-1111-1111-1111-111111111111',
      production: '22222222-2222-2222-2222-222222222222',
    },
  }

  for (const app of ['collector', 'query']) {
    const original = readFileSync(repoPath(`scripts/setup/fixtures/${app}.wrangler.toml`), 'utf8')
    const patched = patchWrangler(original, opts)

    it(`${app}: fills every T03 placeholder and leaves the dev id alone`, () => {
      expect(patched).not.toContain('TODO(T03)')
      expect(patched).not.toContain('example.com')
      expect(patched).toContain(`database_id = "${opts.d1.preview}"`)
      expect(patched).toContain(`database_id = "${opts.d1.production}"`)
      expect(patched).toMatch(/database_id = "00000000-0000-0000-0000-000000000000" # local only/)
      expect(patched.match(/^routes = /gm)).toHaveLength(2)
    })

    it(`${app}: puts each id in its own environment`, () => {
      const prev = patched.slice(
        patched.indexOf('[env.preview]'),
        patched.indexOf('[env.production]'),
      )
      const prod = patched.slice(patched.indexOf('[env.production]'))
      expect(prev).toContain(opts.d1.preview)
      expect(prev).not.toContain(opts.d1.production)
      expect(prod).toContain(opts.d1.production)
      expect(prev).toMatch(/routes = .*-preview\.pulse\.test/)
    })

    it(`${app}: is idempotent`, () => {
      expect(patchWrangler(patched, opts)).toBe(patched)
    })
  }

  it('query: sets the account id in all three blocks', () => {
    const patched = patchWrangler(
      readFileSync(repoPath('scripts/setup/fixtures/query.wrangler.toml'), 'utf8'),
      opts,
    )
    expect(patched.match(new RegExp(`CF_ACCOUNT_ID = "${opts.accountId}"`, 'g'))).toHaveLength(3)
    expect(patched).toContain('APP_ORIGIN = "https://app-preview.pulse.test"')
  })
})

describe('seedWriteKey', () => {
  it('reads the e2e and load write keys from seed-dev.sql', () => {
    const sql = readFileSync(repoPath('tests/e2e/setup/seed-dev.sql'), 'utf8')
    expect(seedWriteKey(sql, 'prj_E2E00000000000000000000A')).toMatch(/^wk_live_xZ3D/)
    expect(seedWriteKey(sql, 'prj_LOAD0000000000000000000A')).toMatch(/^wk_live_HOp1/)
  })
})

describe('pagesSubdomain', () => {
  const list = JSON.stringify([
    { 'Project Name': 'other', 'Project Domains': 'other.pages.dev' },
    {
      'Project Name': 'pulse-dashboard',
      'Project Domains': 'pulse-dashboard-9bi.pages.dev, app.zeep.ooo',
    },
  ])
  it('finds the project and its pages.dev host, suffix included', () => {
    expect(pagesSubdomain(list)).toBe('pulse-dashboard-9bi.pages.dev')
  })
  it('returns null for a missing project or bad JSON', () => {
    expect(pagesSubdomain(list, 'nope')).toBeNull()
    expect(pagesSubdomain('not json')).toBeNull()
  })
})

describe('loadSettings', () => {
  const withFiles = (files, fn) => {
    const dir = mkdtempSync(join(tmpdir(), 'setup-settings-'))
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
      return fn((name) => join(dir, name))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  it('prefers the current file over the legacy one', () => {
    withFiles({ 'new.json': '{"domain":"new.dev"}', 'old.json': '{"domain":"old.dev"}' }, (at) => {
      expect(loadSettings([at('new.json'), at('old.json')])).toEqual({ domain: 'new.dev' })
    })
  })
  it('falls back to the legacy file when the current one is missing', () => {
    withFiles({ 'old.json': '{"domain":"old.dev"}' }, (at) => {
      expect(loadSettings([at('new.json'), at('old.json')])).toEqual({ domain: 'old.dev' })
    })
  })
  it('returns {} when no file exists or the first one found is bad JSON', () => {
    withFiles({ 'new.json': 'not json', 'old.json': '{"domain":"old.dev"}' }, (at) => {
      expect(loadSettings([at('missing.json')])).toEqual({})
      expect(loadSettings([at('new.json'), at('old.json')])).toEqual({})
    })
  })
})
