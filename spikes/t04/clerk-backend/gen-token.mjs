// Generates an RS256 key pair, writes .dev.vars (CLERK_JWT_KEY = public PEM) and prints a __session cookie JWT.
import { generateKeyPair, exportSPKI, SignJWT } from 'jose'
import { writeFileSync } from 'node:fs'

const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true })
const pem = await exportSPKI(publicKey)
writeFileSync('.dev.vars', `CLERK_JWT_KEY="${pem.replace(/\n/g, '\\n')}"\n`)
const now = Math.floor(Date.now() / 1000)
const jwt = await new SignJWT({ sid: 'sess_test', azp: 'http://localhost:8787' })
  .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
  .setSubject('user_test')
  .setIssuedAt(now)
  .setNotBefore(now - 5)
  .setExpirationTime(now + 60)
  .sign(privateKey)
console.log(jwt)
