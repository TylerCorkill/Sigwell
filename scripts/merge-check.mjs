#!/usr/bin/env node
// Post-merge gate for multi-agent builds (retro 2026-12-09 "in-review-with-gaps").
// Usage: node scripts/merge-check.mjs [typecheck] [todos] [deps] [clean-test] [-- <extra turbo args>]
// With no arguments every check runs. Exit 1 if any check fails.
//
//   typecheck   lint + typecheck of every package with --force (no Turbo cache:
//               a cached pass hid a failing @analytics/obs typecheck in v0).
//   todos       TODO(Tnn) comments whose ticket is already merged (a `Tnn:` commit
//               subject on HEAD). Accepted ones are listed in scripts/merge-check-allow.txt.
//   deps        Fails on two majors of a vendor SDK (@clerk/*, @sentry/*, wrangler)
//               in pnpm-lock.yaml, and on a direct dependency whose installed
//               version is deprecated on npm (needs the registry). A known one can be
//               listed in scripts/merge-check-allow.txt as `deprecated <name>  <reason>`.
//   clean-test  Runs the tests in a fresh git worktree of HEAD (no dist/, no cache),
//               so a test script that relies on an earlier build fails here. Only
//               committed work is tested. Extra turbo args after `--` (e.g.
//               `-- --filter=!@analytics/charts` when the local ChromeDriver doesn't
//               match Chrome) apply to the typecheck and clean-test runs.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ALL = ['typecheck', 'todos', 'deps', 'clean-test']
const VENDOR = /^(@clerk\/[^@]+|@sentry\/[^@]+|wrangler)$/
const TODO_DIRS = ['apps', 'packages', 'tests', 'scripts', 'infra', '.github']

const dash = process.argv.indexOf('--')
const args = dash < 0 ? process.argv.slice(2) : process.argv.slice(2, dash)
const turboExtra = dash < 0 ? [] : process.argv.slice(dash + 1)
const unknown = args.filter((a) => !ALL.includes(a))
if (unknown.length) {
  console.error(`unknown check(s): ${unknown.join(', ')}; expected ${ALL.join(', ')}`)
  process.exit(2)
}
const checks = args.length ? args : ALL

const sh = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, ...opts })
const run = (cmd, argv, cwd = root) => spawnSync(cmd, argv, { cwd, stdio: 'inherit' }).status === 0

function typecheck() {
  return run('pnpm', [
    'turbo',
    'run',
    'lint',
    'typecheck',
    '--force',
    '--output-logs=errors-only',
    ...turboExtra,
  ])
}

/** First capture group of each matching line in scripts/merge-check-allow.txt. */
function allowList(re) {
  const file = join(root, 'scripts/merge-check-allow.txt')
  if (!existsSync(file)) return new Set()
  return new Set(
    readFileSync(file, 'utf8')
      .split('\n')
      .map((l) => re.exec(l.trim())?.[1])
      .filter(Boolean),
  )
}

function todos() {
  const merged = new Set(
    sh('git', ['log', '--format=%s'])
      .split('\n')
      .map((s) => /^(T\d+):/.exec(s)?.[1])
      .filter(Boolean),
  )
  const allowed = allowList(/^(TODO\(T\d+\))/)
  const r = spawnSync(
    'git',
    [
      'grep',
      '-n',
      '-E',
      'TODO\\(T[0-9]+\\)',
      '--',
      ...TODO_DIRS,
      ':!**/node_modules/**',
      // Frozen pre-setup copies of the wrangler configs: their TODOs are the test input.
      ':!scripts/setup/fixtures/**',
    ],
    { cwd: root, encoding: 'utf8' },
  )
  const bad = r.stdout
    .split('\n')
    .filter(Boolean)
    .filter((line) => {
      const tags = [...line.matchAll(/TODO\((T\d+)\)/g)].map((m) => m[1])
      return tags.some((t) => merged.has(t) && !allowed.has(`TODO(${t})`))
    })
  if (bad.length) {
    console.error(`todos: ${bad.length} TODO(s) point at tickets already merged:`)
    for (const l of bad) console.error('  ' + l)
    console.error('Do the work, or add the tag with a reason to scripts/merge-check-allow.txt.')
  }
  return bad.length === 0
}

function deps() {
  let ok = true
  // Two majors of one vendor SDK: package keys in the lockfile's `packages:` section.
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
  const section = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'))
  const majors = new Map()
  for (const m of section.matchAll(/^ {2}'?((?:@[^/@\s]+\/)?[^@\s']+)@(\d+)\.[^:']*'?:$/gm)) {
    const [, name, major] = m
    if (!VENDOR.test(name)) continue
    if (!majors.has(name)) majors.set(name, new Set())
    majors.get(name).add(major)
  }
  for (const [name, set] of majors) {
    if (set.size > 1) {
      ok = false
      console.error(
        `deps: ${name} has ${set.size} majors in pnpm-lock.yaml: ${[...set].join(', ')}`,
      )
    }
  }
  // Deprecated direct dependencies (installed version), checked against the registry.
  const pkgs = JSON.parse(sh('pnpm', ['ls', '-r', '--depth', '0', '--json']))
  const direct = new Map()
  for (const p of pkgs)
    for (const k of ['dependencies', 'devDependencies'])
      for (const [n, v] of Object.entries(p[k] ?? {}))
        if (!v.version.startsWith('link:')) direct.set(`${n}@${v.version}`, p.name)
  const knownDeprecated = allowList(/^deprecated\s+(\S+)/)
  for (const [spec, owner] of direct) {
    const r = spawnSync('npm', ['view', spec, 'deprecated'], { encoding: 'utf8' })
    if (r.status !== 0) {
      ok = false
      console.error(`deps: could not query the registry for ${spec}: ${r.stderr.trim()}`)
    } else if (r.stdout.trim()) {
      const name = spec.slice(0, spec.lastIndexOf('@'))
      if (knownDeprecated.has(name)) {
        console.log(`deps: ${spec} is deprecated (known, see merge-check-allow.txt)`)
        continue
      }
      ok = false
      console.error(`deps: ${spec} (in ${owner}) is deprecated: ${r.stdout.trim()}`)
    }
  }
  if (ok)
    console.log(`deps: ${direct.size} direct dependencies checked; no vendor SDK on two majors`)
  return ok
}

function cleanTest() {
  const dir = mkdtempSync(join(tmpdir(), 'merge-check-'))
  const wt = join(dir, 'wt')
  sh('git', ['worktree', 'add', '--detach', wt, 'HEAD'], { stdio: 'ignore' })
  try {
    return (
      run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], wt) &&
      run(
        'pnpm',
        [
          'turbo',
          'run',
          'test',
          '--force',
          '--filter=!@analytics/e2e',
          '--output-logs=errors-only',
          ...turboExtra,
        ],
        wt,
      )
    )
  } finally {
    sh('git', ['worktree', 'remove', '--force', wt])
    rmSync(dir, { recursive: true, force: true })
  }
}

const impl = { typecheck, todos, deps, 'clean-test': cleanTest }
const failed = []
for (const c of checks) {
  console.log(`\n== merge-check: ${c}`)
  if (!impl[c]()) failed.push(c)
}
console.log(failed.length ? `\nmerge-check FAILED: ${failed.join(', ')}` : '\nmerge-check passed')
process.exit(failed.length ? 1 : 0)
