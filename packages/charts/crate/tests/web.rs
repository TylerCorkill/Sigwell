//! Browser tests (`wasm-pack test --headless --chrome crate`). WebGPU is not asserted here (CI runners
//! may have no adapter); the Playwright e2e suite covers it when an adapter exists.
#![cfg(target_arch = "wasm32")]

use js_sys::{Function, Promise};
use sigwell_charts::*;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use wasm_bindgen_test::*;
use web_sys::HtmlCanvasElement;

wasm_bindgen_test_configure!(run_in_browser);

fn canvas() -> HtmlCanvasElement {
    let doc = web_sys::window().unwrap().document().unwrap();
    let c: HtmlCanvasElement = doc.create_element("canvas").unwrap().dyn_into().unwrap();
    c.set_attribute("style", "width:400px;height:260px;display:block")
        .unwrap();
    doc.body().unwrap().append_child(&c).unwrap();
    c
}

async fn sleep(ms: i32) {
    let p = Promise::new(&mut |resolve, _| {
        web_sys::window()
            .unwrap()
            .set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms)
            .unwrap();
    });
    JsFuture::from(p).await.unwrap();
}

fn noop() -> Function {
    Function::new_no_args("")
}

fn get(o: &JsValue, k: &str) -> JsValue {
    js_sys::Reflect::get(o, &k.into()).unwrap()
}

#[wasm_bindgen_test]
async fn bad_kind_is_rejected() {
    let e = create_renderer(canvas(), "metal".into(), noop())
        .await
        .err()
        .unwrap();
    assert_eq!(e.as_string().as_deref(), Some("bad-kind"));
}

#[wasm_bindgen_test]
async fn webgl2_draws_on_demand_and_goes_idle() {
    let before = get(&debug_counters(), "contexts_created").as_f64().unwrap();
    let mut r = create_renderer(canvas(), "webgl2".into(), noop())
        .await
        .unwrap();
    assert_eq!(r.backend(), "webgl2");
    r.resize(400.0, 260.0, 2.0);
    r.set_test_pattern(true);
    sleep(300).await;
    let drawn = r.frames_drawn();
    assert!(drawn >= 1, "first frame should have been drawn");
    // Idle: no RAF loop, no extra draws.
    sleep(700).await;
    assert_eq!(r.frames_drawn(), drawn);
    // A change draws again, exactly once for a burst.
    r.resize(300.0, 200.0, 1.0);
    r.resize(310.0, 200.0, 1.0);
    r.request_frame();
    sleep(300).await;
    assert_eq!(r.frames_drawn(), drawn + 1);

    let layout = r.layout();
    let plot = get(&layout, "plot");
    assert_eq!(get(&plot, "x").as_f64(), Some(48.0));
    assert_eq!(get(&plot, "w").as_f64(), Some(310.0 - 56.0));

    let c = get(&debug_counters(), "contexts_created").as_f64().unwrap();
    assert_eq!(c, before + 1.0);
    r.destroy();
    let d = debug_counters();
    assert_eq!(
        get(&d, "contexts_created").as_f64().unwrap()
            - get(&d, "contexts_destroyed").as_f64().unwrap(),
        get(&d, "live_renderers").as_f64().unwrap()
    );
}

#[wasm_bindgen_test]
async fn buffer_is_capped_at_4096() {
    let c = canvas();
    let mut r = create_renderer(c.clone(), "webgl2".into(), noop())
        .await
        .unwrap();
    r.resize(3000.0, 100.0, 2.0);
    assert_eq!(c.width(), 4096);
    assert_eq!(c.height(), 200);
    r.destroy();
}

#[wasm_bindgen_test]
fn spec_roundtrip_and_errors() {
    // No renderer needed for ticks.
    assert_eq!(ticks_linear(0.0, 7.0, 5), vec![0.0, 2.0, 4.0, 6.0]);
    assert_eq!(ticks_time(0.0, 1.0, 5), vec![0.0]);
}

// ---- T24: line / area pixels (WebGL2, `--features debug-tools`) -------------------------------------

#[cfg(feature = "debug-tools")]
mod line_pixels {
    use super::*;

    const BG: [u8; 3] = [250, 250, 248]; // #fafaf8

    fn spec(kind: &str, extra: &str) -> JsValue {
        js_sys::JSON::parse(&format!(
            r#"{{"kind":"{kind}","x":{{"type":"linear","min":0,"max":1}},"y":{{"type":"linear","min":0,"max":1}},
               "margins":{{"top":0,"right":0,"bottom":0,"left":0}},"lineWidth":2,"ariaLabel":"t"{extra}}}"#
        ))
        .unwrap()
    }

    fn square_canvas() -> HtmlCanvasElement {
        let c = canvas();
        c.set_attribute("style", "width:100px;height:100px;display:block")
            .unwrap();
        c
    }

    async fn renderer(kind: &str, extra: &str) -> Renderer {
        let mut r = create_renderer(square_canvas(), "webgl2".into(), noop())
            .await
            .unwrap();
        r.resize(100.0, 100.0, 1.0);
        r.set_spec(spec(kind, extra)).unwrap();
        r
    }

    fn series(ys: &[&[f32]]) -> js_sys::Array {
        let a = js_sys::Array::new();
        for y in ys {
            a.push(&js_sys::Float32Array::from(*y));
        }
        a
    }

    fn px(r: &Renderer, x: u32, y: u32) -> [u8; 3] {
        let p = r.debug_read_pixel(x, y);
        assert_eq!(p.len(), 4, "pixel ({x},{y}) unavailable");
        [p[0], p[1], p[2]]
    }

    fn near(a: [u8; 3], b: [u8; 3], tol: i32) -> bool {
        a.iter()
            .zip(b)
            .all(|(p, q)| (*p as i32 - q as i32).abs() <= tol)
    }

    fn draw(r: &mut Renderer) {
        r.debug_draw_now();
    }

    #[wasm_bindgen_test]
    async fn line_pixel() {
        let mut r = renderer("line", "").await;
        r.set_columns(&[0.0, 1.0], series(&[&[0.5, 0.5]]), &[0xec4647ff])
            .unwrap();
        draw(&mut r);
        assert!(near(px(&r, 50, 50), [0xec, 0x46, 0x47], 2));
        assert!(near(px(&r, 50, 40), BG, 2));
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn area_pixel() {
        let mut r = renderer("area", "").await;
        r.set_columns(&[0.0, 1.0], series(&[&[0.5, 0.5]]), &[0x257de0ff])
            .unwrap();
        draw(&mut r);
        // 0.12 x #257de0 over #fafaf8
        assert!(
            near(px(&r, 50, 75), [224, 235, 245], 3),
            "{:?}",
            px(&r, 50, 75)
        );
        assert!(near(px(&r, 50, 25), BG, 2));
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn gap_pixels() {
        let mut r = renderer("line", "").await;
        let nan = f32::NAN;
        r.set_columns(
            &[0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
            series(&[&[0.5, 0.5, nan, nan, 0.5, 0.5]]),
            &[0xec4647ff],
        )
        .unwrap();
        draw(&mut r);
        assert!(near(px(&r, 10, 50), [0xec, 0x46, 0x47], 2));
        assert!(near(px(&r, 90, 50), [0xec, 0x46, 0x47], 2));
        assert!(near(px(&r, 50, 50), BG, 2));
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn dash_pixels() {
        let mut r = renderer("line", r#","dashFromX":0"#).await;
        r.set_columns(&[0.0, 1.0], series(&[&[0.5, 0.5]]), &[0xec4647ff])
            .unwrap();
        draw(&mut r);
        // 4 px on, 4 px off by canvas x: pixels 1 and 9 are on, 5 is off
        assert!(near(px(&r, 1, 50), [0xec, 0x46, 0x47], 2));
        assert!(near(px(&r, 5, 50), BG, 2));
        assert!(near(px(&r, 9, 50), [0xec, 0x46, 0x47], 2));
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn append_uploads_only_new_bytes() {
        let mut r = renderer("line", "").await;
        let n = 2000usize;
        let x: Vec<f64> = (0..n).map(|i| i as f64 / n as f64).collect();
        let y: Vec<f32> = vec![0.5; n];
        let ys: Vec<&[f32]> = (0..20).map(|_| &y[..]).collect();
        r.set_columns(&x, series(&ys), &[0xec4647ff; 20]).unwrap();
        let before = get(&debug_counters(), "bytes_uploaded").as_f64().unwrap();
        let one: Vec<&[f32]> = (0..20).map(|_| &[0.5f32][..]).collect();
        r.append_columns(&[1.0], series(&one)).unwrap();
        let after = get(&debug_counters(), "bytes_uploaded").as_f64().unwrap();
        assert_eq!(after - before, 160.0);
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn error_strings_reach_js() {
        let mut r = renderer("line", "").await;
        let e = r.set_columns(&[0.0, 1.0], series(&[]), &[]).err().unwrap();
        assert_eq!(e.as_string().as_deref(), Some("columns: no series"));
        let e = r.append_columns(&[0.0], series(&[&[1.0]])).err().unwrap();
        assert_eq!(e.as_string().as_deref(), Some("append: no columns set"));
        r.set_spec(spec("bar", "")).unwrap();
        let e = r
            .set_columns(&[0.0], series(&[&[1.0]]), &[0])
            .err()
            .unwrap();
        assert_eq!(
            e.as_string().as_deref(),
            Some("columns: data needs kind line or area")
        );
        r.destroy();
    }
}

// ---- T25: rect (bars) pixels (WebGL2, `--features debug-tools`) --------------------------------------

#[cfg(feature = "debug-tools")]
mod rect_pixels {
    use super::*;

    const BG: [u8; 3] = [250, 250, 248]; // #fafaf8
    const ORANGE: [u8; 3] = [0xf4, 0x72, 0x30];
    const GREEN: [u8; 3] = [0x00, 0xb8, 0x94];

    fn spec(x_max: f64) -> JsValue {
        js_sys::JSON::parse(&format!(
            r#"{{"kind":"bar","x":{{"type":"linear","min":0,"max":{x_max}}},"y":{{"type":"linear","min":0,"max":10}},
               "margins":{{"top":0,"right":0,"bottom":0,"left":0}},"ariaLabel":"t"}}"#
        ))
        .unwrap()
    }

    async fn renderer(spec: JsValue) -> Renderer {
        let c = canvas();
        c.set_attribute("style", "width:100px;height:100px;display:block")
            .unwrap();
        let mut r = create_renderer(c, "webgl2".into(), noop()).await.unwrap();
        r.resize(100.0, 100.0, 1.0);
        r.set_spec(spec).unwrap();
        r
    }

    fn px(r: &Renderer, x: u32, y: u32) -> [u8; 3] {
        let p = r.debug_read_pixel(x, y);
        assert_eq!(p.len(), 4, "pixel ({x},{y}) unavailable");
        [p[0], p[1], p[2]]
    }

    fn near(a: [u8; 3], b: [u8; 3], tol: i32) -> bool {
        a.iter()
            .zip(b)
            .all(|(p, q)| (*p as i32 - q as i32).abs() <= tol)
    }

    #[wasm_bindgen_test]
    async fn one_rect_and_edge_snap() {
        let mut r = renderer(spec(10.0)).await;
        r.set_rects(&[2.0], &[4.0], &[0.0], &[5.0], &[0xf47230ff], &[0], 1)
            .unwrap();
        r.debug_draw_now();
        assert!(near(px(&r, 30, 75), ORANGE, 2));
        assert!(near(px(&r, 30, 25), BG, 2));
        assert!(near(px(&r, 50, 75), BG, 2));
        // snapped edges: x = 20 fully coloured, x = 19 clear; right edge 39 coloured, 40 clear
        assert!(near(px(&r, 20, 75), ORANGE, 2));
        assert!(near(px(&r, 19, 75), BG, 2));
        assert!(near(px(&r, 39, 75), ORANGE, 2));
        assert!(near(px(&r, 40, 75), BG, 2));
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn thin_bars_stay_visible() {
        // 90 day bars with gap 0.95 over 100 px: each is 0.055 px wide
        let mut r = renderer(spec(90.0)).await;
        let n = 90usize;
        let x0: Vec<f64> = (0..n).map(|i| i as f64 + 0.475).collect();
        let x1: Vec<f64> = (0..n).map(|i| i as f64 + 0.525).collect();
        r.set_rects(
            &x0,
            &x1,
            &vec![0.0; n],
            &vec![5.0; n],
            &vec![0xf47230ff; n],
            &vec![0; n],
            1,
        )
        .unwrap();
        r.debug_draw_now();
        for i in [3usize, 40, 87] {
            let cx = ((i as f64 + 0.5) * 100.0 / 90.0).floor() as u32;
            assert!(near(px(&r, cx, 75), ORANGE, 2), "bar {i} at x={cx}");
        }
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn highlight_dims_the_others() {
        let mut r = renderer(spec(10.0)).await;
        r.set_rects(
            &[2.0, 6.0],
            &[4.0, 8.0],
            &[0.0, 0.0],
            &[5.0, 5.0],
            &[0xf47230ff, 0x00b894ff],
            &[0, 1],
            2,
        )
        .unwrap();
        r.set_highlight(1);
        r.debug_draw_now();
        // 0.25 x #f47230 over #fafaf8
        let dim = [
            (0.25 * 244.0 + 0.75 * 250.0) as u8,
            (0.25 * 114.0 + 0.75 * 250.0) as u8,
            (0.25 * 48.0 + 0.75 * 248.0) as u8,
        ];
        assert!(near(px(&r, 30, 75), dim, 3), "{:?}", px(&r, 30, 75));
        assert!(near(px(&r, 70, 75), GREEN, 2));
        r.set_highlight(-1);
        r.debug_draw_now();
        assert!(near(px(&r, 30, 75), ORANGE, 2));
        assert!(near(px(&r, 70, 75), GREEN, 2));
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn horizontal_top_n() {
        let s = js_sys::JSON::parse(
            r#"{"kind":"bar","x":{"type":"linear","min":0,"max":10},"y":{"type":"category"},
               "categories":["US","DE","Other"],
               "margins":{"top":0,"right":0,"bottom":0,"left":0},"ariaLabel":"t"}"#,
        )
        .unwrap();
        let mut r = renderer(s).await;
        // values 10, 5, 2 as `topNBars` builds them
        r.set_rects(
            &[0.0, 0.0, 0.0],
            &[10.0, 5.0, 2.0],
            &[-0.4, 0.6, 1.6],
            &[0.4, 1.4, 2.4],
            &[0xf47230ff, 0x00b894ff, 0x9c9c9cff],
            &[0, 0, 0],
            1,
        )
        .unwrap();
        r.debug_draw_now();
        assert!(near(px(&r, 50, 17), ORANGE, 2)); // category 0: top third
        assert!(near(px(&r, 75, 50), BG, 2)); // category 1 ends at x = 50
        assert!(near(px(&r, 40, 50), GREEN, 2));
        assert!(near(px(&r, 15, 83), [0x9c, 0x9c, 0x9c], 2)); // category 2: bottom third
        r.destroy();
    }

    #[wasm_bindgen_test]
    async fn error_strings_reach_js() {
        let mut r = renderer(spec(10.0)).await;
        let e = r
            .set_rects(&[0.0], &[1.0], &[0.0], &[1.0], &[0], &[3], 1)
            .err()
            .unwrap();
        assert_eq!(
            e.as_string().as_deref(),
            Some("rects: series index out of range at 0")
        );
        r.destroy();
    }
}
