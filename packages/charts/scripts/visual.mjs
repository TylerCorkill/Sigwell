// `pnpm test:visual`: the T26 snapshot tests, with the browser running in the Playwright Docker image
// (mcr.microsoft.com/playwright:v<version>-noble) so fonts and GPU emulation match across machines. The demo is served
// from the host; the tests connect to the container's Playwright server. Without a working Docker: prints a message
// and exits 0 (CI has Docker and fails on a diff).
// Pass `--update-snapshots` (test:visual:update) to refresh demo/e2e/__screenshots__/.
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.devDependencies['@playwright/test']
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`@playwright/test must be pinned to an exact version, got ${version}`)
  process.exit(1)
}
const image = `mcr.microsoft.com/playwright:v${version}-noble`

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  console.log('Docker required for visual snapshots; skipping')
  process.exit(0)
}

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts })
if (run('pnpm', ['build:wasm:debug-panic']).status !== 0) process.exit(1)

const port = 3100
const name = `sigwell-charts-pw-${process.pid}`
const server = spawnSync(
  'docker',
  [
    'run',
    '-d',
    '--rm',
    '--init',
    '--ipc=host',
    '--name',
    name,
    '-p',
    `${port}:${port}`,
    image,
    'npx',
    '-y',
    `playwright@${version}`,
    'run-server',
    '--port',
    String(port),
    '--host',
    '0.0.0.0',
  ],
  { encoding: 'utf8' },
)
if (server.status !== 0) {
  console.error(server.stderr)
  process.exit(1)
}
const vite = spawn(
  'pnpm',
  ['exec', 'vite', 'demo', '--port', '5176', '--strictPort', '--host', '--bypass-lock'],
  {
    cwd: root,
    env: { ...process.env, CHARTS_DEBUG_PKG: '1' },
    stdio: 'ignore',
  },
)
const cleanup = () => {
  vite.kill()
  spawnSync('docker', ['stop', name], { stdio: 'ignore' })
}
process.on('SIGINT', () => {
  cleanup()
  process.exit(130)
})

// give the Playwright server and vite a moment to listen
await new Promise((r) => setTimeout(r, 15000))
const update = process.argv.includes('--update-snapshots') ? ['--update-snapshots'] : []
const res = run(
  'pnpm',
  ['exec', 'playwright', 'test', 'states.spec.ts', '--project=main', ...update],
  {
    env: {
      ...process.env,
      PW_VISUAL: '1',
      PW_BASE_URL: 'http://host.docker.internal:5176',
      PW_TEST_CONNECT_WS_ENDPOINT: `ws://127.0.0.1:${port}/`,
    },
  },
)
cleanup()
process.exit(res.status ?? 1)
