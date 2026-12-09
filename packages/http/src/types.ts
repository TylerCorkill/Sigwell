export interface Ctx<Env = unknown, State = Record<string, unknown>> {
  request: Request
  env: Env
  exec: { waitUntil(p: Promise<unknown>): void } // the Worker's ExecutionContext (structural)
  url: URL // new URL(request.url), parsed once
  params: Record<string, string> // from the matched route, URL-decoded ('*' is raw)
  requestId: string // set by the router before any middleware runs
  state: State // per-request bag for middleware
}
export type Handler<Env = unknown, State = Record<string, unknown>> = (
  ctx: Ctx<Env, State>,
) => Response | Promise<Response>
export type Middleware<Env = unknown, State = Record<string, unknown>> = (
  ctx: Ctx<Env, State>,
  next: () => Promise<Response>,
) => Response | Promise<Response>
