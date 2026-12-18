// Shared helpers for the setup scripts (docs/11-setup-guide.md).
// Node built-ins only: these scripts run before `pnpm install`.
import { spawnSync } from 'node:child_process'
import { createPublicKey } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SETTINGS_FILE = join(ROOT, '.sigwell-setup.json')
// Read when SETTINGS_FILE is missing; the next save writes SETTINGS_FILE.
export const LEGACY_SETTINGS_FILE = join(ROOT, '.pulse-setup.json')
export const E2E_TEST_EMAIL = 'e2e+clerk_test@example.com'
export const LOCAL_WRITE_KEY = 'wk_test_localdev00000000000000000'
export const DEFAULT_OP_CLERK_SK = 'op://Pulse/Clerk dev/secret key'

// ------------------------------------------------------------------ pure helpers (unit-tested)

/** Parses KEY=VALUE text into a Map. Ignores comments and blank lines. */
export function parseEnv(text) {
  const out = new Map()
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
    if (m) out.set(m[1], m[2])
  }
  return out
}

/**
 * Sets KEY=value in env-file text, keeping comments and order. Replaces the first
 * uncommented KEY= line (and drops later duplicates), or appends one.
 */
export function upsertEnv(text, key, value) {
  const lines = text.length ? text.replace(/\n$/, '').split('\n') : []
  const re = new RegExp(`^\\s*${key}=`)
  let found = false
  const out = []
  for (const line of lines) {
    if (re.test(line)) {
      if (!found) out.push(`${key}=${value}`)
      found = true
    } else {
      out.push(line)
    }
  }
  if (!found) out.push(`${key}=${value}`)
  return out.join('\n') + '\n'
}

/** A PEM on one line with each line break written as `\n`, as `.dev.vars` needs it. */
export function pemToOneLine(pem) {
  const body = pem.replace(/\r/g, '').trim()
  return body.split('\n').join('\\n') + '\\n'
}

/** Converts an RSA JWK (from Clerk's /v1/jwks) to an SPKI PEM public key. */
export function jwkToPem(jwk) {
  const { kty, n, e } = jwk
  return createPublicKey({ key: { kty, n, e }, format: 'jwk' }).export({
    type: 'spki',
    format: 'pem',
  })
}

/** The Frontend API host a Clerk publishable key encodes (pk_test_<base64 of "host$">). */
export function frontendApiFromPk(pk) {
  const m = /^pk_(test|live)_(.+)$/.exec(pk ?? '')
  if (!m) return null
  const decoded = Buffer.from(m[2], 'base64').toString('utf8')
  return decoded.endsWith('$') ? decoded.slice(0, -1) : null
}

/** The first `CLERK_PUBLISHABLE_KEY = "..."` value under the given wrangler.toml section. */
export function readTomlVar(toml, section, key) {
  let current = ''
  for (const line of toml.split('\n')) {
    const h = /^\s*\[+([^\]]+)\]+/.exec(line)
    if (h) {
      current = h[1].trim()
      continue
    }
    if (current !== section) continue
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)
    if (m) return m[1]
  }
  return null
}

/**
 * Fills the T03 placeholders in a wrangler.toml (or any text): the preview/production D1 ids and
 * account id on `TODO(T03)` lines, example.com -> domain, and the commented-out `routes` lines.
 * The top-level dev database id (all zeros, no TODO) is left alone. Idempotent.
 */
export function patchWrangler(text, { domain, accountId, d1 = {} }) {
  const lines = text.split('\n')
  let env = 'dev'
  const out = []
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    const h = /^\s*\[+([^\]]+)\]+/.exec(line)
    if (h) {
      const name = h[1].trim()
      if (name.startsWith('env.preview')) env = 'preview'
      else if (name.startsWith('env.production')) env = 'production'
    }
    const todo = /TODO\(T03\)/.test(line)
    if (todo && /^\s*database_id\s*=/.test(line) && d1[env]) {
      line = line.replace(/=\s*"[^"]*".*$/, `= "${d1[env]}"`)
    } else if (todo && /^\s*CF_ACCOUNT_ID\s*=/.test(line) && accountId) {
      line = line.replace(/=\s*"[^"]*".*$/, `= "${accountId}"`)
    } else if (
      todo &&
      /^\s*#\s*TODO\(T03\): enable once the real domain zone exists/.test(line) &&
      domain
    ) {
      const next = lines[i + 1] ?? ''
      if (/^\s*#\s*routes\s*=/.test(next)) {
        out.push(next.replace(/^(\s*)#\s*/, '$1').replaceAll('example.com', domain))
        i++
        continue
      }
    }
    if (domain) line = line.replaceAll('example.com', domain)
    out.push(line)
  }
  return out.join('\n')
}

/**
 * The project's own *.pages.dev host from `wrangler pages project list --json`. Cloudflare adds
 * a suffix when the plain name is taken (pulse-dashboard-9bi.pages.dev), so never assume it.
 */
export function pagesSubdomain(listJson, project = 'pulse-dashboard') {
  let list
  try {
    list = JSON.parse(listJson)
  } catch {
    return null
  }
  const p = list.find?.((x) => (x['Project Name'] ?? x.name) === project)
  const domains = String(p?.['Project Domains'] ?? p?.domains ?? '').split(/,\s*/)
  return domains.find((d) => d.endsWith('.pages.dev')) ?? null
}

/** The plain write key (display_key) of a project in tests/e2e/setup/seed-dev.sql. */
export function seedWriteKey(sql, projectId) {
  const re = new RegExp(`'${projectId}'[^;]*?'(wk_(?:live|test)_[A-Za-z0-9]+)'`, 's')
  const block = sql
    .split(/INSERT OR IGNORE INTO /)
    .find((s) => s.startsWith('api_keys') && s.includes(projectId))
  const m = block && re.exec(block)
  return m ? m[1] : null
}

// ------------------------------------------------------------------ output

const tty = process.stdout.isTTY
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s)
export const bold = paint(1)
export const green = paint(32)
export const yellow = paint(33)
export const red = paint(31)
export const dim = paint(2)

export const step = (msg) => console.log(`\n${bold('==')} ${bold(msg)}`)
export const ok = (msg) => console.log(`   ${green('✓')} ${msg}`)
export const warn = (msg) => console.log(`   ${yellow('!')} ${msg}`)
export const info = (msg) => console.log(`   ${msg}`)
export function fail(msg) {
  console.error(`\n${red('✗')} ${msg}`)
  process.exit(1)
}

/** Prints a numbered manual checklist. */
export function checklist(title, items) {
  console.log(`\n${bold(title)}`)
  items.forEach((it, i) => console.log(`   ${i + 1}. ${it}`))
}

// ------------------------------------------------------------------ args, prompts, secrets

export function parseArgs(argv = process.argv.slice(2)) {
  const flags = {}
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=')
      if (v !== undefined) flags[k] = v
      else if (
        argv[i + 1] &&
        !argv[i + 1].startsWith('--') &&
        ['only', 'email', 'domain'].includes(k)
      )
        flags[k] = argv[++i]
      else flags[k] = true
    } else positional.push(a)
  }
  return { flags, positional }
}

/** PULSE_YES=1 answers yes to every confirmation (for scripted runs). Without a terminal and
 * without PULSE_YES, every confirmation is no, so nothing optional happens unattended. */
const autoYes = () => process.env.PULSE_YES === '1'

export async function prompt(question, def = '') {
  if (!process.stdin.isTTY) return def
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    const ans = (await rl.question(`   ${question}${def ? dim(` [${def}]`) : ''}: `)).trim()
    return ans || def
  } finally {
    rl.close()
  }
}

export async function confirm(question, def = true) {
  if (autoYes()) return true
  if (!process.stdin.isTTY) return false
  const ans = (await prompt(`${question} ${def ? '(Y/n)' : '(y/N)'}`)).toLowerCase()
  return ans ? ans.startsWith('y') : def
}

export async function pause(msg = 'Press Enter when done') {
  if (autoYes() || !process.stdin.isTTY) return
  await prompt(dim(msg))
}

/** Reads a line without echoing it. Returns '' when stdin is not a terminal. */
export function promptSecret(question) {
  if (!process.stdin.isTTY) return Promise.resolve('')
  return new Promise((resolve) => {
    process.stdout.write(`   ${question}: `)
    const stdin = process.stdin
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.off('data', onData)
          process.stdout.write(value ? dim(' (hidden)\n') : '\n')
          resolve(value.trim())
          return
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false)
          process.stdout.write('\n')
          process.exit(130)
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1)
        else value += ch
      }
    }
    stdin.on('data', onData)
  })
}

export const hasCommand = (cmd) =>
  spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0

/**
 * Gets a secret: from the env var `envName` if set, else `op read <opRef>` when the 1Password
 * CLI is installed and signed in, else a hidden prompt. Never logs the value.
 */
export async function getSecret({ label, envName, opRef, required = true }) {
  if (envName && process.env[envName]) {
    info(`${label}: from $${envName}`)
    return process.env[envName]
  }
  if (opRef && hasCommand('op')) {
    const r = spawnSync('op', ['read', opRef], { encoding: 'utf8' })
    if (r.status === 0 && r.stdout.trim()) {
      info(`${label}: from 1Password (${opRef})`)
      return r.stdout.trim()
    }
    warn(
      `1Password: could not read ${opRef} (${(r.stderr || '').trim().split('\n')[0] || 'not signed in?'})`,
    )
  }
  const v = await promptSecret(`${label}${required ? '' : dim(' (Enter to skip)')}`)
  if (!v && required) fail(`${label} is required.`)
  return v
}

// ------------------------------------------------------------------ commands

let DRY = false
export const setDryRun = (v) => {
  DRY = Boolean(v)
}
export const isDryRun = () => DRY

/**
 * Runs a command from the repo root, inheriting output. `input` goes to stdin (used to pass
 * secrets without putting them on the command line). In dry-run mode prints the command only.
 */
export function run(
  cmd,
  args,
  { input, allowFail = false, capture = false, env, mutates = true } = {},
) {
  const shown = [cmd, ...args].join(' ')
  if (DRY && mutates) {
    console.log(`   ${dim('[dry-run]')} ${shown}${input !== undefined ? dim(' < (stdin)') : ''}`)
    return { status: 0, stdout: '', stderr: '' }
  }
  console.log(`   ${dim('$ ' + shown)}`)
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    input,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: [
      input !== undefined ? 'pipe' : 'ignore',
      capture ? 'pipe' : 'inherit',
      capture ? 'pipe' : 'inherit',
    ],
  })
  if (r.status !== 0 && !allowFail) {
    if (capture) console.error(r.stderr || r.stdout)
    fail(`Command failed (exit ${r.status}): ${shown}`)
  }
  return r
}

/** Runs a read-only command and returns its stdout (never dry-run). */
export function read(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', ...opts })
}

// ------------------------------------------------------------------ files

export const repoPath = (...p) => join(ROOT, ...p)
export const readText = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '')

/** Writes the file unless dry-run; returns whether the content changed. */
export function writeText(p, text) {
  if (readText(p) === text) return false
  if (DRY) {
    console.log(`   ${dim('[dry-run]')} would write ${p.replace(ROOT + '/', '')}`)
    return true
  }
  writeFileSync(p, text)
  return true
}

/**
 * Creates `target` from `example` if missing, then sets each key in `values`. With
 * `keepFilled`, a key that already has a non-empty value is left as it is.
 */
export function writeEnvFile(target, example, values, { keepFilled = true } = {}) {
  let text = readText(target) || readText(example)
  const current = parseEnv(text)
  const changed = []
  for (const [k, v] of Object.entries(values)) {
    if (
      keepFilled &&
      current.get(k) &&
      current.get(k) !== v &&
      !/REPLACE_ME|example\.com/.test(current.get(k))
    )
      continue
    if (current.get(k) === v) continue
    text = upsertEnv(text, k, v)
    changed.push(k)
  }
  const wrote = writeText(target, text)
  return { wrote, changed }
}

/** The saved setup answers: SETTINGS_FILE, else the pre-rename LEGACY_SETTINGS_FILE, else {}. */
export function loadSettings(files = [SETTINGS_FILE, LEGACY_SETTINGS_FILE]) {
  for (const file of files) {
    if (!existsSync(file)) continue
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return {}
    }
  }
  return {}
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch }
  writeText(SETTINGS_FILE, JSON.stringify(next, null, 2) + '\n')
  return next
}

/** The Clerk dev publishable key committed in apps/query/wrangler.toml [vars]. */
export function devPublishableKey() {
  return readTomlVar(
    readText(repoPath('apps/query/wrangler.toml')),
    'vars',
    'CLERK_PUBLISHABLE_KEY',
  )
}

// ------------------------------------------------------------------ network

/** True if nothing is listening on the port on localhost. */
export function portFree(port) {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => srv.close(() => resolve(true)))
    srv.listen(port, '127.0.0.1')
  })
}

/** Who holds a TCP port (lsof), as "pid command" lines. */
export function portHolders(port) {
  const r = read('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'])
  const out = []
  let pid
  for (const line of (r.stdout || '').split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1)
    if (line.startsWith('c') && pid) out.push({ pid, command: line.slice(1) })
  }
  return out
}

/** Minimal Clerk Backend API client. PULSE_CLERK_API overrides the base URL (tests). */
export function clerk(secretKey) {
  const base = process.env.PULSE_CLERK_API || 'https://api.clerk.com'
  async function call(method, path, body) {
    const res = await fetch(`${base}/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      json = text
    }
    if (!res.ok) {
      const msg = json?.errors?.[0]?.long_message || json?.errors?.[0]?.message || text
      const err = new Error(`Clerk ${method} ${path}: ${res.status} ${msg}`)
      err.status = res.status
      throw err
    }
    return json
  }
  return {
    jwks: () => call('GET', '/jwks'),
    async jwtPem() {
      const { keys } = await call('GET', '/jwks')
      if (!keys?.length) throw new Error('Clerk returned no JWT keys')
      return { pem: jwkToPem(keys[0]), kid: keys[0].kid }
    },
    async findUser(email) {
      const users = await call('GET', `/users?email_address=${encodeURIComponent(email)}`)
      return users[0] ?? null
    },
    createUser: (email) =>
      call('POST', '/users', { email_address: [email], skip_password_requirement: true }),
    invite: (email) =>
      call('POST', '/invitations', { email_address: email, ignore_existing: true }),
  }
}

/** The kid of the instance's public JWKS, read from the Frontend API the pk points at. */
export async function frontendKid(pk) {
  const host = frontendApiFromPk(pk)
  if (!host) return null
  const base = process.env.PULSE_CLERK_FRONTEND || `https://${host}`
  const res = await fetch(`${base}/.well-known/jwks.json`)
  if (!res.ok) return null
  const { keys } = await res.json()
  return keys?.[0]?.kid ?? null
}

/** Checks the sk and pk belong to the same Clerk instance; returns the dev JWT PEM. */
export async function clerkKeysFor(sk, pk) {
  if (!/^sk_test_/.test(sk)) fail('The Clerk secret key must be a development key (sk_test_…).')
  let jwt
  try {
    jwt = await clerk(sk).jwtPem()
  } catch (e) {
    fail(`Clerk rejected the secret key: ${e.message}`)
  }
  if (pk) {
    const kid = await frontendKid(pk).catch(() => null)
    if (kid && kid !== jwt.kid)
      fail(
        'The secret key and the publishable key in apps/query/wrangler.toml come from different Clerk instances.',
      )
  }
  return jwt.pem
}
