# @analytics/charts

Own chart renderer (docs/08 #10): Rust compiled to WASM, WebGPU with a WebGL2 fallback, text in an HTML/SVG
overlay (T26). This package is the shell the primitives plug into (T24 line/area, T25 bars): a Rust crate
(`crate/`), one `Backend` trait with a WebGPU and a WebGL2 implementation, an on-demand render loop, scales and
tick selection, and a React `<Chart>` (`src/`).

## Toolchain (contributors and CI)

```sh
rustup show                          # installs the toolchain pinned in rust-toolchain.toml (+ wasm32 target)
cargo install wasm-pack --locked     # or the official installer
# Chrome (or Chromium) for `wasm-pack test --headless --chrome` (wasm-pack fetches a matching chromedriver)
```

CI wiring is T02.

## Commands

| Command                                       | What                                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm turbo build --filter @analytics/charts` | `wasm-pack build` into `pkg/` (cached by Turbo), then `tsc`                        |
| `pnpm --filter @analytics/charts test`        | forbidden-API check, `cargo test`, `wasm-pack test --headless --chrome`, Vitest    |
| `pnpm --filter @analytics/charts test:unit`   | the same without the browser step                                                  |
| `pnpm --filter @analytics/charts test:e2e`    | Playwright against the demo (`PW_CHANNEL=chrome` uses an installed Chrome)         |
| `pnpm --filter @analytics/charts demo`        | demo page: `?renderer=webgpu`, `?renderer=webgl2`, `?renderer=none`                |
| `pnpm --filter @analytics/charts size`        | size budget: wasm <= 150 KB gzip, JS <= 15 KB gzip (hard ceiling for wasm: 350 KB) |

`test:e2e` builds a second WASM with the `debug-panic` cargo feature (`pkg-debug/`, never published) for the panic
test; the normal build does not export `__debug_panic`.

## Using it

```tsx
import { Chart, setPanicReporter } from '@analytics/charts'

// once, in the dashboard (T08): this package has no Sentry dependency
setPanicReporter((e) => Sentry.captureException(new Error('charts panic: ' + e.message), { extra: e }))

<Chart spec={spec} data={null} testPattern onStatus={(s) => console.log(s)} />
```

- WASM is loaded lazily on the first `<Chart>` (or `preloadCharts()`), never on pages without a chart.
- Status: `loading` -> `ready` (`webgpu` | `webgl2`) | `no-gpu` (a normal state: show the data table) | `error`.
- Backend order lives in `src/loader.ts` (`pickBackend`): `?renderer=` / `forceBackend` (no fallback, no cache), else
  the cached winner, else WebGPU then WebGL2 on a fresh canvas.
- A Rust panic aborts the instance: the loader is poisoned, no further WASM calls are made, every chart reports
  `error: 'renderer crashed'` until the page is reloaded.

## For T24 / T25 / T26

- Add primitives by implementing pipelines against `backend::Backend` (`crate/src/backend/mod.rs`); the uniform
  block is 4 x `vec4<f32>` whose meaning is per pipeline. Allocate buffers with `Renderer::alloc_buffer_id()`.
- `Renderer::layout()` (JS: `renderer.layout()`) returns `{ plot, x: { domain, ticks }, y: { domain, ticks } }`, all in
  CSS px from the canvas top-left, y growing downward. `y_domain`, `nice_domain`, `log_domain` are in `scale.rs`.
- `<Chart onRenderer>` exposes the live renderer handle (demo and tests use it for `frames_drawn()`).
- Wasm-bindgen API notes: this crate builds against web-sys 0.3.107 / wasm-bindgen 0.2.130 (typed `Promise<T>`,
  slices instead of `js_sys::Array`, `gpu_buffer_usage` modules). Keep `Cargo.lock` committed so the
  wasm-bindgen CLI that wasm-pack downloads matches the library exactly.
