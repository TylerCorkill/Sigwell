interface Env {
  LIMITER: { limit(opts: { key: string }): Promise<{ success: boolean }> }
}

// GET /?n=15 calls the limiter n times with one key and returns the success flags.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const n = Number(new URL(request.url).searchParams.get('n') ?? '15')
    const results: boolean[] = []
    for (let i = 0; i < n; i++) {
      results.push((await env.LIMITER.limit({ key: 'spike-key' })).success)
    }
    return Response.json({ results, firstFailure: results.indexOf(false) + 1 || null })
  },
}
