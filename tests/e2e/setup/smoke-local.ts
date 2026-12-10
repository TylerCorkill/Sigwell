// T32: Clerk-free partial run of the v0 pipeline check, for machines without Clerk dev keys.
// It signs a session JWT with a throwaway RSA key (the query Worker verifies it networkless with
// CLERK_JWT_KEY) and replaces the dashboard + Playwright browser with a Node WebSocket. It checks
// the same chain as v0-pipeline.spec.ts steps 2-4 (collector 200 -> LiveDO tick on /api/live ->
// R2 incoming/ via DuckDB) and prints the 5 latencies. It does NOT test the dashboard DOM.
//
//   pnpm --filter @analytics/e2e smoke:local -- --init   # once: writes apps/query/.dev.vars + key
//   (restart the Workers: pnpm --filter @analytics/e2e exec bash setup/start-workers.sh)
//   pnpm --filter @analytics/e2e smoke:local
//
// --init refuses to overwrite an existing apps/query/.dev.vars (it may hold real Clerk keys).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exportPKCS8, exportSPKI, generateKeyPair, importPKCS8, SignJWT } from 'jose'
import { APP_ORIGIN, APP_URL, Duck, INGEST_URL, PROJECT_ID, sleep, waitForIncoming } from './lib.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const DEV_VARS = join(ROOT, 'apps/query/.dev.vars')
const PRIVATE_KEY = join(ROOT, '.wrangler/e2e-stub-private.pem')
const PINGS = 5

async function init(): Promise<void> {
  if (existsSync(DEV_VARS)) {
    console.error(`${DEV_VARS} exists; not overwriting it. Delete it first to use stub auth.`)
    process.exit(1)
  }
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
  const pub = (await exportSPKI(publicKey)).replace(/\n/g, '\\n')
  mkdirSync(dirname(PRIVATE_KEY), { recursive: true })
  writeFileSync(PRIVATE_KEY, await exportPKCS8(privateKey))
  writeFileSync(
    DEV_VARS,
    `CLERK_JWT_KEY="${pub}"\nCLERK_SECRET_KEY=sk_test_stub\nCLERK_PUBLISHABLE_KEY=pk_live_${btoa('clerk.test$')}\nCLERK_WEBHOOK_SECRET=whsec_dGVzdC1zZWNyZXQ=\n`,
  )
  console.log(`wrote ${DEV_VARS} and ${PRIVATE_KEY}; restart the Workers`)
}

async function sessionToken(userId: string): Promise<string> {
  const key = await importPKCS8(readFileSync(PRIVATE_KEY, 'utf8'), 'RS256')
  const now = Math.floor(Date.now() / 1000)
  return (
    new SignJWT({ sid: 'sess_e2e_stub', azp: APP_ORIGIN, iss: 'https://clerk.test' })
      // cat: the session-token category real Clerk tokens carry; @clerk/backend 3 rejects JWTs without it.
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' })
      .setSubject(userId)
      .setIssuedAt(now - 5)
      .setNotBefore(now - 5)
      .setExpirationTime(now + 600)
      .sign(key)
  )
}

interface Tick {
  at: number
  t: number
  counts: Record<string, number>
}

async function main(): Promise<void> {
  const writeKey = process.env.E2E_WRITE_KEY
  const userId = process.env.E2E_CLERK_USER_ID
  if (!writeKey || !userId)
    throw new Error('set E2E_WRITE_KEY and E2E_CLERK_USER_ID (tests/e2e/.env)')
  if (!existsSync(PRIVATE_KEY)) throw new Error('run with --init first')
  const runId = randomUUID()
  const jwt = await sessionToken(userId)

  const wsUrl = APP_URL.replace(/^http/, 'ws') + `/api/live?project=${PROJECT_ID}`
  const frames: { at: number; msg: Record<string, unknown> }[] = []
  const ticks: Tick[] = []
  // Node's global WebSocket (undici) accepts a headers option.
  const WS = WebSocket as unknown as new (u: string, o: unknown) => WebSocket
  const ws = new WS(wsUrl, {
    headers: {
      Origin: APP_ORIGIN,
      Cookie: `__session=${jwt}; __client_uat=${Math.floor(Date.now() / 1000) - 10}`,
    },
  })
  ws.addEventListener('message', (e) => {
    const at = Date.now()
    const msg = JSON.parse(String(e.data)) as Record<string, unknown>
    frames.push({ at, msg })
    if (msg.type === 'tick' && msg.channel === 'all:1s') {
      ticks.push({ at, t: Number(msg.t), counts: msg.counts as Record<string, number> })
    }
  })
  await new Promise<void>((res, rej) => {
    ws.addEventListener('open', () => res())
    ws.addEventListener('error', () => rej(new Error('websocket error (auth? Origin?)')))
  })
  const deadline = Date.now() + 5000
  while (!frames.some((f) => f.msg.type === 'hello')) {
    if (Date.now() > deadline) throw new Error('no hello frame: ' + JSON.stringify(frames))
    await sleep(50)
  }
  ws.send(JSON.stringify({ v: 1, type: 'subscribe', channels: ['all:1s'] }))
  await sleep(300)

  const latencies: number[] = []
  for (let i = 0; i < PINGS; i++) {
    const now = new Date().toISOString()
    const body = {
      sentAt: now,
      batch: [
        {
          type: 'track',
          messageId: randomUUID(),
          timestamp: now,
          anonymousId: `anon_smoke_${runId.slice(0, 8)}`,
          event: 'e2e_ping',
          properties: { e2e_run_id: runId, e2e_run_total: PINGS },
        },
      ],
    }
    const t0 = Date.now()
    const res = await fetch(`${INGEST_URL}/v1/batch`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${writeKey}:`).toString('base64'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    const ack = (await res.json()) as { accepted?: number }
    if (res.status !== 200 || ack.accepted !== 1) throw new Error(`ping ${i}: ${res.status}`)
    const t1 = await waitTick(ticks, t0)
    latencies.push(t1 - t0)
    await sleep(3000)
  }
  ws.close()
  console.log('live latencies ms:', latencies.join(', '))
  if (latencies.some((l) => l >= 2000)) throw new Error('a ping took >= 2000 ms')

  const duck = await Duck.open()
  const dir = join(tmpdir(), `e2e-smoke-${runId}`)
  const n = await waitForIncoming(duck, dir, runId, PINGS)
  duck.close()
  console.log(`incoming/ rows for this run: ${n}`)
  if (n !== PINGS) throw new Error(`expected ${PINGS} rows in incoming/, got ${n}`)
  console.log('smoke-local OK')
}

async function waitTick(ticks: Tick[], t0: number): Promise<number> {
  const stop = Date.now() + 5000
  while (Date.now() < stop) {
    const hit = ticks.find(
      (k) => k.at >= t0 && (k.counts.e2e_ping ?? 0) >= 1 && k.t >= Math.floor(t0 / 1000) - 1,
    )
    if (hit) return hit.at
    await sleep(10)
  }
  throw new Error('no tick with e2e_ping within 5 s')
}

if (process.argv.includes('--init')) await init()
else await main()
