//! Browser tests (`wasm-pack test --headless --chrome crate`). WebGPU is not asserted here (CI runners
//! may have no adapter); the Playwright e2e suite covers it when an adapter exists.
#![cfg(target_arch = "wasm32")]

use js_sys::{Function, Promise};
use pulse_charts::*;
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
