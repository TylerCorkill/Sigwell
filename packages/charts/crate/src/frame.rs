//! Scene state, layout and the render-on-demand flags. No wasm types here, so it is `cargo test`able.

use crate::scale::{LinearScale, LogScale};
use crate::ticks::{ticks_linear, ticks_log, ticks_time_interval};
use serde::{Deserialize, Serialize};

pub const MAX_BUFFER_PX: u32 = 4096;
pub const MARGIN_TOP: f64 = 8.0;
pub const MARGIN_RIGHT: f64 = 8.0;
pub const MARGIN_BOTTOM: f64 = 24.0;
pub const MARGIN_LEFT: f64 = 48.0;

pub const CLEAR_RGBA: [f32; 4] = [250.0 / 255.0, 250.0 / 255.0, 248.0 / 255.0, 1.0]; // #fafaf8
pub const TEST_RECT_RGBA: [f32; 4] = [37.0 / 255.0, 125.0 / 255.0, 224.0 / 255.0, 1.0]; // #257de0

// ---- ChartSpec (mirrors src/types.ts) -----------------------------------------

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Line,
    Area,
    Bar,
    StackedBar,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum XType {
    Time,
    Linear,
    /// One integer index per category (T25); domain `[-0.5, N - 0.5]`.
    Category,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum YType {
    Linear,
    Log,
    /// Horizontal bars (T25): index 0 is at the top.
    Category,
}

#[derive(Deserialize, Clone, Debug)]
pub struct XSpec {
    #[serde(rename = "type")]
    pub ty: XType,
    /// Domain ends (x units; ms epoch for time). A missing end is taken from the data.
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    /// Live sliding window: the domain is `[last_x - window, last_x]` and older points are compacted away.
    #[serde(default)]
    pub window: Option<f64>,
}

impl XSpec {
    pub fn new(ty: XType) -> Self {
        Self {
            ty,
            min: None,
            max: None,
            window: None,
        }
    }
}

/// CSS px; overrides the default margins.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Margins {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

impl Margins {
    pub const DEFAULT: Margins = Margins {
        top: MARGIN_TOP,
        right: MARGIN_RIGHT,
        bottom: MARGIN_BOTTOM,
        left: MARGIN_LEFT,
    };
}

#[derive(Deserialize, Clone, Debug)]
pub struct YSpec {
    #[serde(rename = "type")]
    pub ty: YType,
    pub min: Option<f64>,
    pub max: Option<f64>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChartSpec {
    pub kind: Kind,
    pub x: XSpec,
    pub y: YSpec,
    #[serde(default)]
    pub y_format: Option<String>,
    #[serde(default)]
    pub aria_label: String,
    #[serde(default)]
    pub margins: Option<Margins>,
    /// CSS px, default 2.
    #[serde(default)]
    pub line_width: Option<f64>,
    /// Segments that end at a point with x >= this draw dashed (the "Open period" state).
    #[serde(default)]
    pub dash_from_x: Option<f64>,
    /// Labels of a `category` axis (T25).
    #[serde(default)]
    pub categories: Option<Vec<String>>,
}

impl ChartSpec {
    pub fn margins(&self) -> Margins {
        self.margins.unwrap_or(Margins::DEFAULT)
    }
}

// ---- Layout ----------------------------------------------------------------------

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Tick {
    pub value: f64,
    /// CSS px relative to the canvas top-left, y growing downward.
    pub px: f64,
    /// Category axes only: `categories[value]` (T26 draws it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct AxisLayout {
    pub domain: [f64; 2],
    pub ticks: Vec<Tick>,
    /// Time axes (T26): the tick interval chosen (`1s` .. `1y`, `Ny`); `None` (JS `null`) on other axes.
    pub interval: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Layout {
    pub plot: Rect,
    pub x: AxisLayout,
    pub y: AxisLayout,
}

pub fn plot_rect(css_w: f64, css_h: f64) -> Rect {
    plot_rect_with(css_w, css_h, Margins::DEFAULT)
}

pub fn plot_rect_with(css_w: f64, css_h: f64, m: Margins) -> Rect {
    Rect {
        x: m.left,
        y: m.top,
        w: (css_w - m.left - m.right).max(0.0),
        h: (css_h - m.top - m.bottom).max(0.0),
    }
}

/// Target tick counts the layout uses for a plot rect (also used to pick the y domain).
pub fn y_tick_target(plot: &Rect) -> u32 {
    ((plot.h / 50.0).floor() as u32).max(2)
}

/// Domains are `(0, 1)` on both axes when there is no data.
pub fn compute_layout(css_w: f64, css_h: f64, spec: Option<&ChartSpec>) -> Layout {
    compute_layout_domains(css_w, css_h, spec, (0.0, 1.0), None)
}

/// `xd` absolute x domain; `yd` the y domain (`None` = `(0, 1)`), both from the data primitive (T24/T25).
pub fn compute_layout_domains(
    css_w: f64,
    css_h: f64,
    spec: Option<&ChartSpec>,
    xd: (f64, f64),
    yd: Option<(f64, f64)>,
) -> Layout {
    let plot = plot_rect_with(css_w, css_h, spec.map_or(Margins::DEFAULT, |s| s.margins()));
    let x_target = ((plot.w / 90.0).floor() as u32).max(2);
    let y_target = y_tick_target(&plot);
    let yd = yd.unwrap_or((0.0, 1.0));

    let x_scale = LinearScale::new(xd.0, xd.1, plot.x, plot.x + plot.w);
    let cats: &[String] = spec
        .and_then(|s| s.categories.as_deref())
        .unwrap_or_default();
    let mut x_interval = None;
    let x_ticks: Vec<Tick> = if spec.map(|s| s.x.ty) == Some(XType::Category) {
        category_ticks(cats, plot.x, plot.w)
    } else {
        match spec.map(|s| s.x.ty) {
            Some(XType::Time) => {
                let (t, iv) = ticks_time_interval(xd.0, xd.1, x_target);
                x_interval = iv;
                t
            }
            _ => ticks_linear(xd.0, xd.1, x_target),
        }
        .into_iter()
        .map(|v| Tick {
            value: v,
            px: x_scale.map(v),
            label: None,
        })
        .collect()
    };

    let y_ticks = if spec.map(|s| s.y.ty) == Some(YType::Category) {
        category_ticks(cats, plot.y, plot.h)
    } else if spec.map(|s| s.y.ty) == Some(YType::Log) {
        let s = LogScale {
            d0: yd.0,
            d1: yd.1,
            r0: plot.y + plot.h,
            r1: plot.y,
        };
        ticks_log(yd.0, yd.1)
            .into_iter()
            .map(|v| Tick {
                value: v,
                px: s.map(v),
                label: None,
            })
            .collect()
    } else {
        let s = LinearScale::new(yd.0, yd.1, plot.y + plot.h, plot.y);
        ticks_linear(yd.0, yd.1, y_target)
            .into_iter()
            .map(|v| Tick {
                value: v,
                px: s.map(v),
                label: None,
            })
            .collect()
    };

    Layout {
        plot,
        x: AxisLayout {
            domain: [xd.0, xd.1],
            ticks: x_ticks,
            interval: x_interval,
        },
        y: AxisLayout {
            domain: [yd.0, yd.1],
            ticks: y_ticks,
            interval: None,
        },
    }
}

/// One tick per category index at the band centre of `[start, start + len]` (screen px). Domain `[-0.5, N - 0.5]`.
/// On a y axis index 0 is therefore at the top (screen y grows downward), the reverse of a value axis.
fn category_ticks(cats: &[String], start: f64, len: f64) -> Vec<Tick> {
    let n = cats.len().max(1) as f64;
    cats.iter()
        .enumerate()
        .map(|(i, c)| Tick {
            value: i as f64,
            px: start + (i as f64 + 0.5) / n * len,
            label: Some(c.clone()),
        })
        .collect()
}

/// Domain of a category axis with `n` categories.
pub fn category_domain(n: usize) -> (f64, f64) {
    (-0.5, n.max(1) as f64 - 0.5)
}

/// Drawing-buffer size in physical px for a CSS size, capped at `MAX_BUFFER_PX` per side.
pub fn buffer_px(css_w: f64, css_h: f64, dpr: f64) -> (u32, u32) {
    let f = |v: f64| ((v * dpr).round().max(1.0) as u32).min(MAX_BUFFER_PX);
    (f(css_w), f(css_h))
}

/// Uniform block of the test-rect pipeline: `v[0]` = clip-space rect (x0, y0, x1, y1) covering the
/// middle 50% of the plot rect, `v[1]` = premultiplied colour.
pub fn test_rect_uniforms(css_w: f64, css_h: f64, plot: Rect) -> [f32; 16] {
    let to_clip_x = |px: f64| (px / css_w * 2.0 - 1.0) as f32;
    let to_clip_y = |py: f64| (1.0 - py / css_h * 2.0) as f32;
    let (x0, x1) = (plot.x + 0.25 * plot.w, plot.x + 0.75 * plot.w);
    let (y0, y1) = (plot.y + 0.25 * plot.h, plot.y + 0.75 * plot.h);
    let mut u = [0.0f32; 16];
    u[0] = to_clip_x(x0);
    u[1] = to_clip_y(y0);
    u[2] = to_clip_x(x1);
    u[3] = to_clip_y(y1);
    u[4..8].copy_from_slice(&TEST_RECT_RGBA);
    u
}

// ---- dirty flag / frame scheduling ---------------------------------------------------

/// Render-on-demand bookkeeping. At most one frame is pending; nothing re-arms itself.
#[derive(Default, Debug)]
pub struct FrameState {
    pub dirty: bool,
    pub frame_pending: bool,
    pub frames_drawn: u32,
}

impl FrameState {
    /// Anything that changes the picture. Returns true when the caller must schedule a RAF.
    pub fn invalidate(&mut self) -> bool {
        self.dirty = true;
        self.want_frame()
    }

    /// True (and marks pending) when a RAF must be scheduled now.
    pub fn want_frame(&mut self) -> bool {
        if self.frame_pending {
            return false;
        }
        self.frame_pending = true;
        true
    }

    /// RAF fired. Returns true when the caller should draw. `hidden` pages skip the draw and stay dirty.
    pub fn on_frame(&mut self, hidden: bool) -> bool {
        self.frame_pending = false;
        if !self.dirty || hidden {
            return false;
        }
        self.dirty = false;
        self.frames_drawn += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_frame_per_burst_and_idle_is_zero() {
        let mut f = FrameState::default();
        assert!(f.invalidate()); // first change schedules a RAF
        assert!(!f.invalidate()); // second change in the same tick does not
        assert!(!f.invalidate());
        assert!(f.on_frame(false));
        assert_eq!(f.frames_drawn, 1);
        // idle: a stray RAF draws nothing
        assert!(!f.on_frame(false));
        assert_eq!(f.frames_drawn, 1);
        // new change schedules again
        assert!(f.invalidate());
        assert!(f.on_frame(false));
        assert_eq!(f.frames_drawn, 2);
    }

    #[test]
    fn hidden_page_skips_draw_but_stays_dirty() {
        let mut f = FrameState::default();
        f.invalidate();
        assert!(!f.on_frame(true));
        assert!(f.dirty && !f.frame_pending);
        assert_eq!(f.frames_drawn, 0);
        // visible again: caller requests a frame because dirty
        assert!(f.want_frame());
        assert!(f.on_frame(false));
        assert_eq!(f.frames_drawn, 1);
    }

    #[test]
    fn buffer_is_capped_per_side() {
        assert_eq!(buffer_px(300.0, 200.0, 2.0), (600, 400));
        assert_eq!(buffer_px(300.4, 200.0, 1.5), (451, 300));
        assert_eq!(buffer_px(3000.0, 200.0, 2.0), (4096, 400));
        assert_eq!(buffer_px(0.0, 0.0, 1.0), (1, 1));
    }

    #[test]
    fn layout_before_data() {
        let l = compute_layout(400.0, 260.0, None);
        assert_eq!(
            l.plot,
            Rect {
                x: 48.0,
                y: 8.0,
                w: 344.0,
                h: 228.0
            }
        );
        assert_eq!(l.x.domain, [0.0, 1.0]);
        assert_eq!(l.y.domain, [0.0, 1.0]);
        // y: floor(228/50) = 4 -> step 0.25*... ticks_linear(0,1,4): 0.25 -> 0,.25,.5,.75,1
        let ys: Vec<f64> = l.y.ticks.iter().map(|t| t.value).collect();
        assert_eq!(ys, vec![0.0, 0.25, 0.5, 0.75, 1.0]);
        // y px grows downward: value 0 at the bottom of the plot, 1 at the top
        assert_eq!(l.y.ticks[0].px, 8.0 + 228.0);
        assert_eq!(l.y.ticks[4].px, 8.0);
        assert_eq!(l.x.ticks[0].px, 48.0);
    }

    #[test]
    fn time_axis_has_single_tick_at_zero() {
        let spec: ChartSpec = ChartSpec {
            kind: Kind::Line,
            x: XSpec::new(XType::Time),
            y: YSpec {
                ty: YType::Linear,
                min: None,
                max: None,
            },
            y_format: None,
            aria_label: String::new(),
            margins: None,
            line_width: None,
            dash_from_x: None,
            categories: None,
        };
        let l = compute_layout(400.0, 260.0, Some(&spec));
        assert_eq!(
            l.x.ticks,
            vec![Tick {
                value: 0.0,
                px: 48.0,
                label: None
            }]
        );
    }

    #[test]
    fn tiny_canvas_does_not_go_negative() {
        let l = compute_layout(10.0, 10.0, None);
        assert_eq!((l.plot.w, l.plot.h), (0.0, 0.0));
        assert!(l.y.ticks.len() >= 1);
    }

    #[test]
    fn test_rect_is_middle_half_of_plot() {
        let plot = plot_rect(400.0, 260.0); // x 48..392, y 8..236
        let u = test_rect_uniforms(400.0, 260.0, plot);
        let (x0, x1) = (48.0 + 86.0, 48.0 + 258.0); // 134 .. 306 px
        assert!((u[0] as f64 - (x0 / 400.0 * 2.0 - 1.0)).abs() < 1e-6);
        assert!((u[2] as f64 - (x1 / 400.0 * 2.0 - 1.0)).abs() < 1e-6);
        let (y0, y1) = (8.0 + 57.0, 8.0 + 171.0);
        assert!((u[1] as f64 - (1.0 - y0 / 260.0 * 2.0)).abs() < 1e-6);
        assert!((u[3] as f64 - (1.0 - y1 / 260.0 * 2.0)).abs() < 1e-6);
        assert!(u[1] > u[3]); // clip +1 is the top
        assert_eq!(&u[4..8], &TEST_RECT_RGBA);
    }
}
