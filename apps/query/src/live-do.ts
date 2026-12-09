import { DurableObject } from 'cloudflare:workers'

// Stub so the DO migration deploys; real logic comes in T09/T14/T19.
export class LiveDO extends DurableObject {
  async ping() {
    return 'pong'
  }
}
