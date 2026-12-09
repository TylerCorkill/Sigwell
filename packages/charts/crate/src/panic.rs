//! Panic hook: logs to the console, then tells the JS reporter registered with
//! `set_panic_reporter` (the dashboard forwards it to Sentry; this package has no Sentry dependency).
//! With `panic = "abort"` the instance is unusable afterwards; the TS loader marks itself poisoned.

use std::cell::RefCell;
use std::sync::Once;
use wasm_bindgen::JsValue;

thread_local! {
    static REPORTER: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
}

static INSTALL: Once = Once::new();

pub fn set_reporter(cb: js_sys::Function) {
    REPORTER.with(|r| *r.borrow_mut() = Some(cb));
}

pub fn install() {
    INSTALL.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            console_error_panic_hook::hook(info);
            let message = match info.payload().downcast_ref::<&str>() {
                Some(s) => (*s).to_string(),
                None => match info.payload().downcast_ref::<String>() {
                    Some(s) => s.clone(),
                    None => "panic".to_string(),
                },
            };
            let location = info
                .location()
                .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_default();
            // try_with/try_borrow: never panic inside the hook.
            let cb = REPORTER
                .try_with(|r| r.try_borrow().ok().and_then(|r| r.clone()))
                .ok()
                .flatten();
            if let Some(cb) = cb {
                let obj = js_sys::Object::new();
                let _ = js_sys::Reflect::set(&obj, &"message".into(), &message.into());
                let _ = js_sys::Reflect::set(&obj, &"location".into(), &location.into());
                let _ = cb.call1(&JsValue::NULL, &obj);
            }
        }));
    });
}
