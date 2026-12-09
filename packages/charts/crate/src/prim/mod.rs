//! Data primitives. `line` is primitive L (T24), `rect` is primitive R (T25), T36 `heat`. They share the uniform block
//! convention in `uniforms` and the `PlotCtx` below.

pub mod line;
pub mod rect;
pub mod uniforms;

use crate::frame::{Kind, Rect};
use std::cell::Cell;
use uniforms::DataUniforms;

thread_local! {
    static BYTES_UPLOADED: Cell<u64> = const { Cell::new(0) };
}

/// Counts bytes sent to the GPU by data primitives (`debug_counters().bytes_uploaded`).
pub fn add_uploaded(n: u64) {
    BYTES_UPLOADED.with(|c| c.set(c.get() + n));
}

pub fn bytes_uploaded() -> u64 {
    BYTES_UPLOADED.with(|c| c.get())
}

pub fn next_pow2(n: usize) -> usize {
    n.max(1).next_power_of_two()
}

/// Per-frame facts every data primitive needs.
#[derive(Clone, Debug)]
pub struct PlotCtx {
    pub kind: Kind,
    pub log: bool,
    /// Absolute x domain (same units as the data).
    pub xdomain: (f64, f64),
    /// y domain in data units (not log10'd).
    pub ydomain: (f64, f64),
    /// CSS px.
    pub plot: Rect,
    /// Drawing-buffer px per CSS px, (x, y); already reflects the 4096 px cap.
    pub scale: (f64, f64),
    /// Drawing-buffer size.
    pub buf: (u32, u32),
    pub line_width_css: f64,
    pub dash_from_x: Option<f64>,
}

impl PlotCtx {
    pub fn scissor(&self) -> Option<[u32; 4]> {
        line::scissor_rect(self.plot, self.scale, self.buf)
    }

    /// The shared uniform block fields (section 3 of T24). x is relative to `origin`.
    pub fn uniforms(&self, origin: f64) -> DataUniforms {
        let (y0, y1) = if self.log {
            (self.ydomain.0.log10(), self.ydomain.1.log10())
        } else {
            self.ydomain
        };
        DataUniforms {
            domain: [
                (self.xdomain.0 - origin) as f32,
                (self.xdomain.1 - origin) as f32,
                y0 as f32,
                y1 as f32,
            ],
            plot: [
                (self.plot.x * self.scale.0) as f32,
                (self.plot.y * self.scale.1) as f32,
                (self.plot.w * self.scale.0) as f32,
                (self.plot.h * self.scale.1) as f32,
            ],
            canvas: [self.buf.0 as f32, self.buf.1 as f32],
            line_width: (self.line_width_css * self.scale.0) as f32,
            dpr: self.scale.0 as f32,
        }
    }
}
