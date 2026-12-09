// Install snippets for the dashboard's Members & keys page. Pure string functions:
// no DOM access, so the dashboard can import this without loading the SDK.
// Write keys are public by design (docs/06-auth.md §5), so the full key is shown.

export function npmSnippet(o: { writeKey: string; host: string }): string {
  return `npm install @analytics/sdk-web

import { Analytics } from '@analytics/sdk-web'

export const analytics = Analytics.load({
  writeKey: '${o.writeKey}',
  host: '${o.host}',
})

analytics.page()
analytics.identify('user_1234', { plan: 'pro' })
analytics.track('project_created', { template: 'web' })`
}

export function scriptTagSnippet(o: { writeKey: string; host: string; scriptUrl: string }): string {
  return `<script src="${o.scriptUrl}"></script>
<script>
  window.analytics = PulseAnalytics.Analytics.load({ writeKey: '${o.writeKey}', host: '${o.host}' })
  window.analytics.page()
</script>`
}
