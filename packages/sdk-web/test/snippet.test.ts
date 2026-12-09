import { describe, expect, it } from 'vitest'
import { npmSnippet, scriptTagSnippet } from '../src/snippet'

const o = { writeKey: 'wk_live_3fT9qLm2Xc8RvB1nK7pY4dZw', host: 'https://ingest.example.com' }

describe('snippets', () => {
  it('npmSnippet', () => {
    expect(npmSnippet(o)).toMatchInlineSnapshot(`
      "npm install @analytics/sdk-web

      import { Analytics } from '@analytics/sdk-web'

      export const analytics = Analytics.load({
        writeKey: 'wk_live_3fT9qLm2Xc8RvB1nK7pY4dZw',
        host: 'https://ingest.example.com',
      })

      analytics.page()
      analytics.identify('user_1234', { plan: 'pro' })
      analytics.track('project_created', { template: 'web' })"
    `)
  })

  it('scriptTagSnippet', () => {
    const s = scriptTagSnippet({ ...o, scriptUrl: 'https://cdn.example.com/pulse.iife.js' })
    expect(s).toMatchInlineSnapshot(`
      "<script src="https://cdn.example.com/pulse.iife.js"></script>
      <script>
        window.analytics = PulseAnalytics.Analytics.load({ writeKey: 'wk_live_3fT9qLm2Xc8RvB1nK7pY4dZw', host: 'https://ingest.example.com' })
        window.analytics.page()
      </script>"
    `)
    expect(s).toContain(o.writeKey)
    expect(s).toContain(o.host)
  })
})
