// Vite `?raw` imports (used to read wrangler.toml in test/wrangler-limits.test.ts).
declare module '*?raw' {
  const text: string
  export default text
}
