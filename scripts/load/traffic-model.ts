// T32: traffic generator for the v0 load test, ported from prototypes/v0-simulator.html
// (newUser, simEvent, makeEvent and the COUNTRY / OS / STEPS / NEXTP constants).
//
// Differences from the simulator (ticket T32 section 2):
//  - Poisson arrivals at 3,000,000 events / 30 days = 1.157 events/s (EVENTS_PER_SECOND).
//  - Default event is a `page` call (stored as `$page`); funnel steps are `track` calls with the
//    simulator's NEXTP probabilities; an `identify` ($identify) is sent right after a user first
//    gets a userId (at signed_up).
//  - Events are real wire events (doc 07 section 2) with a per-user userAgent, session id, seq.
//  - Every event carries properties.load_run_id.
//
// Pure and seedable: the same seed gives the same events. No I/O, no clock reads.
import type { WireEvent } from '@analytics/spec'

/** 3M events / 30 days. The doc 00 section 8 ceiling. */
export const EVENTS_PER_SECOND = 3_000_000 / (30 * 24 * 3600)

export const COUNTRY: readonly (readonly [string, number])[] = [
  ['US', 0.38],
  ['DE', 0.11],
  ['GB', 0.09],
  ['IN', 0.08],
  ['FR', 0.06],
  ['BR', 0.05],
  ['CA', 0.05],
  ['JP', 0.18],
]
export const OS: readonly (readonly [string, number])[] = [
  ['macOS', 0.36],
  ['Windows', 0.31],
  ['iOS', 0.14],
  ['Android', 0.11],
  ['Linux', 0.08],
]
export const STEPS = [
  'signed_up',
  'project_created',
  'invite_sent',
  'checkout_started',
  'plan_upgraded',
] as const
/** Probability of advancing from stage i to stage i+1 on an event of a user at stage i. */
export const NEXTP = [0.3, 0.55, 0.4, 0.35, 0.6] as const

/** Stored names the model may produce (what the collector writes to `event`). */
export const STORED_EVENT_NAMES: readonly string[] = ['$page', '$identify', ...STEPS]

const LOCALE: Record<string, string> = {
  US: 'en-US',
  DE: 'de-DE',
  GB: 'en-GB',
  IN: 'en-IN',
  FR: 'fr-FR',
  BR: 'pt-BR',
  CA: 'en-CA',
  JP: 'ja-JP',
}

// Realistic user agents (Chrome / Safari / Firefox) per OS, so UA parsing and enrichment run on
// real-looking strings.
const UAS: Record<string, readonly string[]> = {
  macOS: [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0',
  ],
  Windows: [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0',
  ],
  iOS: [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1',
  ],
  Android: [
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0',
  ],
  Linux: [
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
  ],
}

const PAGES: readonly { path: string; title: string }[] = [
  { path: '/', title: 'Home' },
  { path: '/pricing', title: 'Pricing' },
  { path: '/docs', title: 'Docs' },
  { path: '/blog', title: 'Blog' },
  { path: '/signup', title: 'Sign up' },
  { path: '/dashboard', title: 'Dashboard' },
  { path: '/settings', title: 'Settings' },
]
const STEP_PATH: Record<string, string> = {
  signed_up: '/signup',
  project_created: '/projects/new',
  invite_sent: '/settings/members',
  checkout_started: '/billing',
  plan_upgraded: '/billing/success',
}

export interface ModelConfig {
  seed: number
  loadRunId: string
  /** Probability that an event comes from a brand-new user (simulator: 0.22). */
  newUserProbability?: number
  /** Size of the recent-user pool (simulator: 500). */
  poolSize?: number
  /** Rate in events per second at multiplier 1. */
  eventsPerSecond?: number
  /** Origin used for page URLs. */
  siteOrigin?: string
}

interface SimUser {
  anon: string
  userId: string | null
  stage: number
  country: string
  os: string
  ua: string
  sessionId: string
  seq: number
  path: string
}

/** mulberry32: small, fast, seedable. Returns floats in [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hex = (n: number, width: number): string => (n >>> 0).toString(16).padStart(width, '0')

export class TrafficModel {
  private readonly rnd: () => number
  private readonly users: SimUser[] = []
  private readonly pendingIdentify: SimUser[] = []
  private readonly cfg: Required<Omit<ModelConfig, 'seed' | 'loadRunId'>> & ModelConfig
  private nextUserNo = 0

  constructor(cfg: ModelConfig) {
    this.cfg = {
      newUserProbability: 0.22,
      poolSize: 500,
      eventsPerSecond: EVENTS_PER_SECOND,
      siteOrigin: 'https://load.example',
      ...cfg,
    }
    this.rnd = makeRng(cfg.seed)
  }

  /** Seconds until the next arrival (exponential, Poisson process) at `multiplier` x the base rate. */
  nextGapSec(multiplier = 1): number {
    const rate = this.cfg.eventsPerSecond * multiplier
    return -Math.log(1 - this.rnd()) / rate
  }

  /** The next wire event, created at `nowMs` (epoch ms). */
  nextEvent(nowMs: number): WireEvent {
    const queued = this.pendingIdentify.shift()
    if (queued) return this.identifyEvent(queued, nowMs)
    const user =
      this.users.length < 8 || this.rnd() < this.cfg.newUserProbability
        ? this.newUser()
        : this.users[Math.floor(this.rnd() * this.users.length)]!
    let step: (typeof STEPS)[number] | null = null
    if (user.stage < 5 && this.rnd() < NEXTP[user.stage]!) step = STEPS[user.stage]!
    if (step === null) return this.pageEvent(user, nowMs)
    return this.stepEvent(user, step, nowMs)
  }

  private wpick(table: readonly (readonly [string, number])[]): string {
    let r = this.rnd()
    for (const [v, w] of table) {
      r -= w
      if (r <= 0) return v
    }
    return table[table.length - 1]![0]
  }

  private newUser(): SimUser {
    const os = this.wpick(OS)
    const uas = UAS[os]!
    const country = this.wpick(COUNTRY)
    const no = this.nextUserNo++
    const user: SimUser = {
      anon: `anon_${hex(Math.floor(this.rnd() * 4e9), 8)}${hex(no, 4)}`,
      userId: null,
      stage: 0,
      country,
      os,
      ua: uas[Math.floor(this.rnd() * uas.length)]!,
      sessionId: `sess_${hex(Math.floor(this.rnd() * 4e9), 8)}`,
      seq: 0,
      path: '/',
    }
    this.users.push(user)
    if (this.users.length > this.cfg.poolSize) this.users.shift()
    return user
  }

  /** UUIDv7-shaped id: 48-bit ms timestamp, version 7, random rest. */
  private messageId(nowMs: number): string {
    const ts = Math.floor(nowMs).toString(16).padStart(12, '0')
    const r = () => hex(Math.floor(this.rnd() * 4e9), 8)
    return `${ts.slice(0, 8)}-${ts.slice(8)}-7${r().slice(0, 3)}-${'89ab'[Math.floor(this.rnd() * 4)]}${r().slice(0, 3)}-${r()}${r().slice(0, 4)}`
  }

  private base(user: SimUser, nowMs: number, path: string) {
    const seq = user.seq++
    user.path = path
    return {
      messageId: this.messageId(nowMs),
      timestamp: new Date(nowMs).toISOString(),
      anonymousId: user.anon,
      ...(user.userId ? { userId: user.userId } : {}),
      context: {
        userAgent: user.ua,
        locale: LOCALE[user.country] ?? 'en-US',
        page: { path, url: this.cfg.siteOrigin + path },
        session: { id: user.sessionId, ...(seq === 0 ? { start: true } : {}) },
        seq,
      },
    }
  }

  private pageEvent(user: SimUser, nowMs: number): WireEvent {
    const page = PAGES[Math.floor(this.rnd() * PAGES.length)]!
    return {
      type: 'page',
      ...this.base(user, nowMs, page.path),
      name: page.title,
      properties: {
        path: page.path,
        url: this.cfg.siteOrigin + page.path,
        title: `${page.title} | Load`,
        referrer: user.seq === 1 ? 'https://www.google.com/' : this.cfg.siteOrigin + user.path,
        load_run_id: this.cfg.loadRunId,
      },
    } as WireEvent
  }

  private stepEvent(user: SimUser, step: (typeof STEPS)[number], nowMs: number): WireEvent {
    if (step === 'signed_up' && !user.userId) {
      user.userId = `u_${user.anon.slice(5)}`
      this.pendingIdentify.push(user)
    }
    user.stage = Math.max(user.stage, STEPS.indexOf(step) + 1)
    return {
      type: 'track',
      ...this.base(user, nowMs, STEP_PATH[step]!),
      event: step,
      properties: { step: STEPS.indexOf(step) + 1, load_run_id: this.cfg.loadRunId },
    } as WireEvent
  }

  private identifyEvent(user: SimUser, nowMs: number): WireEvent {
    return {
      type: 'identify',
      ...this.base(user, nowMs, user.path),
      userId: user.userId!,
      // The wire identify call has no `properties` (the collector would drop it), so the run tag
      // goes into traits; verify-archive.ts counts both.
      traits: {
        plan: 'free',
        country: user.country,
        created_at: new Date(nowMs).toISOString(),
        load_run_id: this.cfg.loadRunId,
      },
    } as WireEvent
  }
}

/** The stored `event` name the collector will write for a wire event. */
export function storedName(e: WireEvent): string {
  if (e.type === 'page') return '$page'
  if (e.type === 'identify') return '$identify'
  if (e.type === 'track') return e.event
  return `$${e.type}`
}
