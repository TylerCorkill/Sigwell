#!/usr/bin/env node
// pnpm team:invite <email> [--invite]: adds a team member to the Clerk development instance.
// Sign-up there is Restricted, so new people can't create their own accounts.
//   default   creates the user directly; they sign in with GitHub or Google using that email.
//   --invite  sends a Clerk invitation email instead.
// Then prints the message to send them.
import {
  DEFAULT_OP_CLERK_SK,
  bold,
  clerk,
  fail,
  getSecret,
  ok,
  parseArgs,
  parseEnv,
  readText,
  read,
  repoPath,
  step,
} from './lib.mjs'

const { flags, positional } = parseArgs()
const email = positional[0]
if (!email || !email.includes('@')) fail('Usage: pnpm team:invite <email> [--invite]')

const stored = parseEnv(readText(repoPath('apps/query/.dev.vars'))).get('CLERK_SECRET_KEY')
const sk =
  process.env.PULSE_CLERK_SECRET_KEY ||
  (stored?.startsWith('sk_test_') ? stored : '') ||
  (await getSecret({
    label: 'Clerk development secret key (sk_test_…)',
    opRef: process.env.PULSE_OP_CLERK_SK || DEFAULT_OP_CLERK_SK,
  }))

step(`Add ${email} to the Clerk development instance`)
const api = clerk(sk)
const existing = await api.findUser(email).catch((e) => fail(e.message))
if (existing) ok(`already a user: ${existing.id}`)
else if (flags.invite) {
  await api.invite(email).catch((e) => fail(e.message))
  ok('invitation sent')
} else {
  const u = await api.createUser(email).catch((e) => fail(e.message))
  ok(`created ${u.id}`)
}

const remote = read('git', ['remote', 'get-url', 'origin']).stdout?.trim() || '<repo url>'
console.log(`
${bold('Send them this:')}

  You now have access to the Sigwell development sign-in (${email}).
  1. git clone ${remote} && cd ${
    remote
      .split('/')
      .pop()
      ?.replace(/\.git$/, '') || 'analytics'
  }
  2. Install Node 26 and run: corepack enable
  3. Get the Clerk development secret key: install the 1Password CLI (op) and sign in
     to the shared vault, or ask me for it.
  4. pnpm onboard
  5. pnpm dev:all   then open http://localhost:5173 and sign in with GitHub or Google as ${email}
`)
