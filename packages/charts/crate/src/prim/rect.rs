//! Primitive R (T25): instanced rectangles with a colour per instance. Draws bars and stacked bars; the query (or the
//! TS presets) does the maths, this module never bins or stacks. Packing, validation, domains and the draw-call plan
//! are plain Rust (no JS types), so they are `cargo test`able against a mock `Backend`.

use super::uniforms::*;
use super::{PlotCtx, add_uploaded, next_pow2};
use crate::backend::*;
use crate::frame::Rect;
use crate::frame::{ChartSpec, Kind, XSpec, XType, YType, category_domain, y_tick_target};
use crate::scale::{log_domain, y_domain};

pub const MAX_RECTS: usize = 200_000;
pub const MAX_KEYS: usize = 65_535;
pub const MIN_CAPACITY: usize = 256;
/// Bytes per instance: `x0 x1 y0 y1` (f32 x4), colour (unorm8x4), series (f32).
pub const STRIDE: u64 = 24;

/// Highlight: bit1 of the flags word, `v[3].x` = series index.
const FLAG_HIGHLIGHT: u32 = FLAG_DIMMED;

/// Rect capacity for `n` rects: `max(256, next_pow2(n))`.
pub fn capacity_for(n: usize) -> usize {
    MIN_CAPACITY.max(next_pow2(n))
}

/// Validation of `set_rects`, in the order of the ticket (first failure wins). `lens` = lengths of
/// `x0, x1, y0, y1, color, series`.
pub fn validate_rects(
    spec: Option<&ChartSpec>,
    lens: [usize; 6],
    series: &[u16],
    n_keys: usize,
) -> Result<(), String> {
    let Some(spec) = spec else {
        return Err("rects: no spec".into());
    };
    if !matches!(spec.kind, Kind::Bar | Kind::StackedBar) {
        return Err("rects: data needs a bar kind".into());
    }
    if spec.x.ty == XType::Category && spec.y.ty == YType::Category {
        return Err("rects: two category axes".into());
    }
    if lens.iter().any(|&l| l != lens[0]) {
        return Err("rects: array length mismatch".into());
    }
    if lens[0] > MAX_RECTS {
        return Err("rects: more than 200000 rects".into());
    }
    if n_keys > MAX_KEYS {
        return Err("rects: more than 65535 keys".into());
    }
    if let Some(i) = series.iter().position(|&s| s as usize >= n_keys) {
        return Err(format!("rects: series index out of range at {i}"));
    }
    Ok(())
}

/// Result of packing: the instance bytes and what the domains need.
#[derive(Clone, Debug, PartialEq)]
pub struct Packed {
    pub bytes: Vec<u8>,
    /// Rects kept (NaN / empty rects dropped).
    pub n: usize,
    /// `min(x0)` over kept rects; stored x values are relative to it.
    pub origin: f64,
    /// Absolute extents over kept rects (both ends of each rect): x, y, and the smallest y > 0 (log axes).
    pub x_min: f64,
    pub x_max: f64,
    pub y_min: f64,
    pub y_max: f64,
    pub y_min_pos: f64,
}

/// Packs the rects. `x0 > x1` is swapped (x is stored with `x0 <= x1`); y is stored as given (the shader normalises,
/// and `y0` is the baseline end for the 1 px minimum). Rects with a non-finite coordinate, `x0 == x1` or `y0 == y1`
/// are skipped.
pub fn pack_rects(
    x0: &[f64],
    x1: &[f64],
    y0: &[f32],
    y1: &[f32],
    color: &[u32],
    series: &[u16],
) -> Packed {
    let n = x0.len();
    let keep = |i: usize| {
        x0[i].is_finite()
            && x1[i].is_finite()
            && y0[i].is_finite()
            && y1[i].is_finite()
            && x0[i] != x1[i]
            && y0[i] != y1[i]
    };
    let mut origin = f64::INFINITY;
    let (mut x_max, mut y_min, mut y_max, mut y_min_pos) = (
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
    );
    let mut kept = 0usize;
    for i in 0..n {
        if !keep(i) {
            continue;
        }
        kept += 1;
        let (lo, hi) = (x0[i].min(x1[i]), x0[i].max(x1[i]));
        origin = origin.min(lo);
        x_max = x_max.max(hi);
        for y in [y0[i] as f64, y1[i] as f64] {
            y_min = y_min.min(y);
            y_max = y_max.max(y);
            if y > 0.0 {
                y_min_pos = y_min_pos.min(y);
            }
        }
    }
    let origin = if kept == 0 { 0.0 } else { origin };
    let mut bytes = Vec::with_capacity(kept * STRIDE as usize);
    for i in 0..n {
        if !keep(i) {
            continue;
        }
        let (lo, hi) = (x0[i].min(x1[i]), x0[i].max(x1[i]));
        bytes.extend_from_slice(&((lo - origin) as f32).to_le_bytes());
        bytes.extend_from_slice(&((hi - origin) as f32).to_le_bytes());
        bytes.extend_from_slice(&y0[i].to_le_bytes());
        bytes.extend_from_slice(&y1[i].to_le_bytes());
        let c = color[i]; // 0xRRGGBBAA -> bytes r, g, b, a (unorm8x4)
        bytes.extend_from_slice(&[(c >> 24) as u8, (c >> 16) as u8, (c >> 8) as u8, c as u8]);
        bytes.extend_from_slice(&(series[i] as f32).to_le_bytes());
    }
    Packed {
        bytes,
        n: kept,
        origin,
        x_min: if kept == 0 { f64::NAN } else { origin },
        x_max: if kept == 0 { f64::NAN } else { x_max },
        y_min: if kept == 0 { f64::NAN } else { y_min },
        y_max: if kept == 0 { f64::NAN } else { y_max },
        y_min_pos: if y_min_pos.is_finite() {
            y_min_pos
        } else {
            f64::NAN
        },
    }
}

/// A zero-width or reversed domain would divide by zero in the shaders.
fn fix(d: (f64, f64)) -> (f64, f64) {
    if d.1 > d.0 && d.0.is_finite() && d.1.is_finite() {
        d
    } else if d.0.is_finite() {
        (d.0, d.0 + 1.0)
    } else {
        (0.0, 1.0)
    }
}

/// CPU-side facts about the uploaded rects (the instance bytes live in the backend, which keeps its own copy for
/// context-loss restore).
#[derive(Clone, Debug)]
pub struct RectData {
    pub n: usize,
    pub n_keys: usize,
    pub origin: f64,
    pub x_min: f64,
    pub x_max: f64,
    pub y_min: f64,
    pub y_max: f64,
    pub y_min_pos: f64,
}

impl Default for RectData {
    fn default() -> Self {
        Self {
            n: 0,
            n_keys: 0,
            origin: 0.0,
            x_min: f64::NAN,
            x_max: f64::NAN,
            y_min: f64::NAN,
            y_max: f64::NAN,
            y_min_pos: f64::NAN,
        }
    }
}

impl RectData {
    /// `(x domain, y domain)` in data units for the chart's axes (section 2 of the ticket). A category axis is
    /// `[-0.5, N - 0.5]` (the y one is reversed only in the uniform block, see `PlotCtx` use in `lib.rs`); the value
    /// axis uses `y_domain` / `log_domain` over both ends of every rect; a time/linear x is `spec` or the data extent.
    pub fn domains(&self, spec: &ChartSpec, plot: &Rect) -> ((f64, f64), (f64, f64)) {
        let n_cats = spec.categories.as_ref().map_or(0, |c| c.len());
        let x_target = ((plot.w / 90.0).floor() as u32).max(2);
        let y_target = y_tick_target(plot);
        let has = self.n > 0;
        let x = match spec.x.ty {
            XType::Category => category_domain(n_cats),
            _ if spec.y.ty == YType::Category => {
                // Horizontal bars: x is the value axis.
                fix(y_domain(
                    self.x_min, self.x_max, spec.x.min, spec.x.max, x_target,
                ))
            }
            _ => x_axis_domain(&spec.x, has, self.x_min, self.x_max),
        };
        let y = match spec.y.ty {
            YType::Category => category_domain(n_cats),
            YType::Linear => fix(y_domain(
                self.y_min, self.y_max, spec.y.min, spec.y.max, y_target,
            )),
            YType::Log => log_domain(self.y_min_pos, self.y_max, spec.y.min, spec.y.max),
        };
        (x, y)
    }
}

fn x_axis_domain(spec: &XSpec, has: bool, min: f64, max: f64) -> (f64, f64) {
    if !has {
        return fix((spec.min.unwrap_or(0.0), spec.max.unwrap_or(1.0)));
    }
    fix((spec.min.unwrap_or(min), spec.max.unwrap_or(max)))
}

pub type IdAlloc<'a> = &'a mut dyn FnMut() -> BufferId;

/// `RectData` plus its GPU buffer. All GPU access goes through `Backend`, so context-loss restore replays the CPU copy.
#[derive(Default)]
pub struct RectChart {
    pub data: RectData,
    buf: Option<BufferId>,
    /// Rect capacity of `buf`.
    cap: usize,
    highlight: Option<usize>,
    /// CPU copy of every packed instance and the stats of the full set, kept so the legend can hide series (T26).
    all_bytes: Vec<u8>,
    all: RectData,
    hidden: bool,
}

impl RectChart {
    pub fn set_highlight(&mut self, series: i32) {
        self.highlight = if series >= 0 && (series as usize) < self.data.n_keys {
            Some(series as usize)
        } else {
            None
        };
    }

    pub fn highlight(&self) -> Option<usize> {
        self.highlight
    }

    pub fn capacity(&self) -> usize {
        self.cap
    }

    /// Replaces everything. Re-uploads within capacity are one `write_buffer_range` from 0; larger ones reallocate.
    pub fn set_rects(
        &mut self,
        be: &mut dyn Backend,
        alloc: IdAlloc,
        packed: &Packed,
        n_keys: usize,
    ) {
        let needed = capacity_for(packed.n);
        if packed.n > 0 {
            match self.buf {
                Some(id) if needed <= self.cap => be.write_buffer_range(id, 0, &packed.bytes),
                existing => {
                    let id = existing.unwrap_or_else(alloc);
                    be.alloc_buffer(id, needed * STRIDE as usize, &packed.bytes);
                    self.buf = Some(id);
                    self.cap = needed;
                }
            }
            add_uploaded(packed.bytes.len() as u64);
        }
        self.data = RectData {
            n: packed.n,
            n_keys,
            origin: packed.origin,
            x_min: packed.x_min,
            x_max: packed.x_max,
            y_min: packed.y_min,
            y_max: packed.y_max,
            y_min_pos: packed.y_min_pos,
        };
        self.all = self.data.clone();
        self.all_bytes.clear();
        self.all_bytes.extend_from_slice(&packed.bytes);
        self.hidden = false; // a new data set resets the mask
        // A highlight on a series that no longer exists is dropped.
        if self.highlight.is_some_and(|h| h >= n_keys) {
            self.highlight = None;
        }
    }

    pub fn clear(&mut self, be: &mut dyn Backend) {
        if let Some(id) = self.buf.take() {
            be.destroy_buffer(id);
        }
        self.cap = 0;
        self.data = RectData::default();
        self.all = RectData::default();
        self.all_bytes = Vec::new();
        self.hidden = false;
        self.highlight = None;
    }

    /// Hides series (T26 legend): `mask[i] = 1` hides every rect of series `i`. The visible rects are re-uploaded
    /// compacted (draw order kept) and the y extents are recomputed over them; the x extent stays that of all rects
    /// so the time axis does not jump. A mask that hides every series is ignored.
    pub fn set_hidden(&mut self, be: &mut dyn Backend, mask: &[u8]) {
        let Some(buf) = self.buf else {
            return;
        };
        let n_keys = self.all.n_keys;
        let hides = |s: usize| mask.get(s).copied().unwrap_or(0) != 0;
        let series_of =
            |inst: &[u8]| f32::from_le_bytes([inst[20], inst[21], inst[22], inst[23]]) as usize;
        let any_visible = self
            .all_bytes
            .chunks_exact(STRIDE as usize)
            .any(|c| !hides(series_of(c)));
        let any_hidden = (0..n_keys).any(hides);
        if !any_hidden || !any_visible {
            if self.hidden {
                be.write_buffer_range(buf, 0, &self.all_bytes);
                self.data = self.all.clone();
                self.hidden = false;
                self.data.n_keys = n_keys;
            }
            return;
        }
        let mut bytes = Vec::with_capacity(self.all_bytes.len());
        let (mut y_min, mut y_max, mut y_pos) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY);
        for c in self.all_bytes.chunks_exact(STRIDE as usize) {
            if hides(series_of(c)) {
                continue;
            }
            bytes.extend_from_slice(c);
            for k in [8usize, 12] {
                let y = f32::from_le_bytes([c[k], c[k + 1], c[k + 2], c[k + 3]]) as f64;
                y_min = y_min.min(y);
                y_max = y_max.max(y);
                if y > 0.0 {
                    y_pos = y_pos.min(y);
                }
            }
        }
        be.write_buffer_range(buf, 0, &bytes);
        self.data = RectData {
            n: bytes.len() / STRIDE as usize,
            y_min,
            y_max,
            y_min_pos: if y_pos.is_finite() { y_pos } else { f64::NAN },
            ..self.all.clone()
        };
        self.hidden = true;
    }

    /// One instanced draw (4-vertex strip, `n` instances), scissored to the plot rect. Draw order = input order.
    pub fn draw_calls(&self, pipeline: PipelineId, ctx: &PlotCtx) -> Vec<DrawCall> {
        let Some(buf) = self.buf else {
            return Vec::new();
        };
        if self.data.n == 0 {
            return Vec::new();
        }
        let mut flags = if ctx.log { FLAG_LOG } else { 0 };
        let mut hl = -1.0f32;
        if let Some(h) = self.highlight {
            flags |= FLAG_HIGHLIGHT;
            hl = h as f32;
        }
        vec![DrawCall {
            pipeline,
            buffers: vec![(0, buf, 0)],
            uniforms: pack(&ctx.uniforms(self.data.origin), flags, [hl, 0.0, 0.0, 0.0]),
            vertex_count: 4,
            instance_count: self.data.n as u32,
            scissor: ctx.scissor(),
        }]
    }
}

const RECT_ATTRS: &[VertexAttr] = &[
    VertexAttr {
        location: 0,
        format: VertexFormat::F32x4,
        offset: 0,
    },
    VertexAttr {
        location: 1,
        format: VertexFormat::Unorm8x4,
        offset: 16,
    },
    VertexAttr {
        location: 2,
        format: VertexFormat::F32,
        offset: 20,
    },
];

pub const RECT_PIPELINE: PipelineDesc = PipelineDesc {
    label: "rect",
    wgsl: include_str!("../../shaders/rect.wgsl"),
    glsl_vert: include_str!("../../shaders/rect.vert.glsl"),
    glsl_frag: include_str!("../../shaders/rect.frag.glsl"),
    buffers: &[VertexBufferLayout {
        slot: 0,
        stride: STRIDE as u32,
        step: StepMode::Instance,
        attrs: RECT_ATTRS,
    }],
    topology: Topology::TriangleStrip,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::{Margins, YSpec, compute_layout_domains, plot_rect_with};
    use std::collections::HashMap;

    #[derive(Default)]
    struct Mock {
        bufs: HashMap<u32, Vec<u8>>,
        allocs: Vec<(u32, usize, usize)>,
        ranges: Vec<(u32, u64, usize)>,
        destroyed: Vec<u32>,
    }

    impl Backend for Mock {
        fn kind(&self) -> BackendKind {
            BackendKind::WebGl2
        }
        fn resize(&mut self, _: u32, _: u32) {}
        fn write_buffer(&mut self, id: BufferId, bytes: &[u8], _: BufferUsage) {
            self.bufs.insert(id.0, bytes.to_vec());
        }
        fn write_buffer_range(&mut self, id: BufferId, off: u64, bytes: &[u8]) {
            self.ranges.push((id.0, off, bytes.len()));
            let b = self.bufs.get_mut(&id.0).unwrap();
            b[off as usize..off as usize + bytes.len()].copy_from_slice(bytes);
        }
        fn alloc_buffer(&mut self, id: BufferId, cap: usize, initial: &[u8]) {
            self.allocs.push((id.0, cap, initial.len()));
            let mut v = vec![0u8; cap];
            v[..initial.len()].copy_from_slice(initial);
            self.bufs.insert(id.0, v);
        }
        fn destroy_buffer(&mut self, id: BufferId) {
            self.destroyed.push(id.0);
            self.bufs.remove(&id.0);
        }
        fn create_pipeline(&mut self, _: &PipelineDesc) -> PipelineId {
            PipelineId(0)
        }
        fn draw(&mut self, _: [f32; 4], _: &[DrawCall]) {}
        fn is_lost(&self) -> bool {
            false
        }
        fn destroy(&mut self) {}
    }

    fn ids() -> impl FnMut() -> BufferId {
        let mut n = 0;
        move || {
            n += 1;
            BufferId(n)
        }
    }

    /// `"<kind> <x> <y>"`, x in {time, linear, category}, y in {linear, log, category}.
    fn spec(kind_axes: &str) -> ChartSpec {
        let p: Vec<&str> = kind_axes.split(' ').collect();
        ChartSpec {
            kind: match p[0] {
                "bar" => Kind::Bar,
                "stacked_bar" => Kind::StackedBar,
                _ => Kind::Line,
            },
            x: XSpec::new(match p[1] {
                "time" => XType::Time,
                "category" => XType::Category,
                _ => XType::Linear,
            }),
            y: YSpec {
                ty: match p[2] {
                    "log" => YType::Log,
                    "category" => YType::Category,
                    _ => YType::Linear,
                },
                min: None,
                max: None,
            },
            y_format: None,
            aria_label: "t".into(),
            margins: None,
            line_width: None,
            dash_from_x: None,
            categories: None,
        }
    }

    fn f32s(b: &[u8]) -> Vec<f32> {
        b.chunks(4)
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect()
    }

    fn rects1() -> Packed {
        pack_rects(&[2.0], &[4.0], &[0.0], &[5.0], &[0xf47230ff], &[0])
    }

    #[test]
    fn packing_subtracts_the_origin_and_encodes_colour() {
        let t0 = 1.7e12;
        let p = pack_rects(
            &[t0 + 60_000.0, t0],
            &[t0 + 120_000.0, t0 + 30_000.0],
            &[1.0, 2.0],
            &[3.0, 4.0],
            &[0xf47230ff, 0x00b89480],
            &[0, 1],
        );
        assert_eq!((p.n, p.origin), (2, t0));
        assert_eq!(p.bytes.len(), 48);
        let a = f32s(&p.bytes[0..16]);
        assert_eq!(a, vec![60_000.0, 120_000.0, 1.0, 3.0]);
        assert_eq!(&p.bytes[16..20], &[0xf4, 0x72, 0x30, 0xff]);
        assert_eq!(f32s(&p.bytes[20..24]), vec![0.0]);
        assert_eq!(f32s(&p.bytes[24..40]), vec![0.0, 30_000.0, 2.0, 4.0]);
        assert_eq!(&p.bytes[40..44], &[0x00, 0xb8, 0x94, 0x80]);
        assert_eq!(f32s(&p.bytes[44..48]), vec![1.0]);
    }

    #[test]
    fn nan_empty_and_reversed_rects() {
        let p = pack_rects(
            &[0.0, 1.0, 2.0, 3.0, 5.0],
            &[1.0, 2.0, 2.0, 4.0, 4.0],
            &[0.0, f32::NAN, 0.0, 7.0, 0.0],
            &[1.0, 2.0, 1.0, 3.0, 2.0],
            &[0; 5],
            &[0; 5],
        );
        // rect 1: NaN, rect 2: x0 == x1 -> dropped; rect 3: y0 > y1 kept as given; rect 4: x0 > x1 swapped
        assert_eq!(p.n, 3);
        assert_eq!(f32s(&p.bytes[0..16]), vec![0.0, 1.0, 0.0, 1.0]);
        assert_eq!(f32s(&p.bytes[24..40]), vec![3.0, 4.0, 7.0, 3.0]);
        assert_eq!(f32s(&p.bytes[48..64]), vec![4.0, 5.0, 0.0, 2.0]);
        assert_eq!((p.y_min, p.y_max), (0.0, 7.0));
        let q = pack_rects(&[0.0], &[1.0], &[2.0], &[2.0], &[0], &[0]);
        assert_eq!(q.n, 0); // y0 == y1
        assert!(q.bytes.is_empty());
        // extents see both ends of a reversed rect
        let r = pack_rects(&[0.0], &[1.0], &[9.0], &[-2.0], &[0], &[0]);
        assert_eq!((r.y_min, r.y_max), (-2.0, 9.0));
    }

    #[test]
    fn errors_in_order() {
        let s = spec("bar linear linear");
        let ok = [2usize; 6];
        assert_eq!(
            validate_rects(None, ok, &[0, 0], 1).unwrap_err(),
            "rects: no spec"
        );
        assert_eq!(
            validate_rects(Some(&spec("line linear linear")), ok, &[0, 0], 1).unwrap_err(),
            "rects: data needs a bar kind"
        );
        // 2 (kind) wins over 3 (two category axes) and 4 (length)
        assert_eq!(
            validate_rects(
                Some(&spec("area category category")),
                [1, 2, 3, 4, 5, 6],
                &[],
                0
            )
            .unwrap_err(),
            "rects: data needs a bar kind"
        );
        // 3 beats 4
        assert_eq!(
            validate_rects(
                Some(&spec("bar category category")),
                [1, 2, 3, 4, 5, 6],
                &[],
                0
            )
            .unwrap_err(),
            "rects: two category axes"
        );
        // 4 beats 5/6/7
        assert_eq!(
            validate_rects(Some(&s), [300_000, 1, 1, 1, 1, 1], &[9], 70_000).unwrap_err(),
            "rects: array length mismatch"
        );
        // 5 beats 6/7
        assert_eq!(
            validate_rects(Some(&s), [200_001; 6], &[], 70_000).unwrap_err(),
            "rects: more than 200000 rects"
        );
        assert!(validate_rects(Some(&s), [200_000; 6], &vec![0; 200_000], 1).is_ok());
        // 6 beats 7
        assert_eq!(
            validate_rects(Some(&s), ok, &[9, 9], 65_536).unwrap_err(),
            "rects: more than 65535 keys"
        );
        assert!(validate_rects(Some(&s), ok, &[0, 0], 65_535).is_ok());
        // 7: first offending index, even for a rect that would be dropped later
        assert_eq!(
            validate_rects(Some(&s), [3; 6], &[0, 1, 2], 2).unwrap_err(),
            "rects: series index out of range at 2"
        );
        // n = 0 is valid
        assert!(validate_rects(Some(&s), [0; 6], &[], 0).is_ok());
        // horizontal (y category only) is fine
        assert!(validate_rects(Some(&spec("bar linear category")), ok, &[0, 0], 1).is_ok());
    }

    fn plot_of(h: f64) -> Rect {
        plot_rect_with(
            100.0,
            h,
            Margins {
                top: 0.0,
                right: 0.0,
                bottom: 0.0,
                left: 0.0,
            },
        )
    }

    #[test]
    fn stacked_domain_uses_the_top_of_the_stack() {
        let s = spec("stacked_bar time linear");
        // two stacks: 0..30 + 30..70 and 0..50; y1 max = 70 -> 77 -> nice
        let p = pack_rects(
            &[0.0, 0.0, 10.0],
            &[8.0, 8.0, 18.0],
            &[0.0, 30.0, 0.0],
            &[30.0, 70.0, 50.0],
            &[0; 3],
            &[0, 1, 0],
        );
        let mut c = RectChart::default();
        let mut m = Mock::default();
        c.set_rects(&mut m, &mut ids(), &p, 2);
        let (xd, yd) = c.data.domains(&s, &plot_of(200.0));
        assert_eq!(xd, (0.0, 18.0));
        assert_eq!(yd.0, 0.0);
        assert_eq!(yd.1, 80.0);
    }

    #[test]
    fn bars_100_to_120_start_at_zero() {
        let s = spec("bar linear linear");
        let p = pack_rects(
            &[0.0, 1.0],
            &[0.8, 1.8],
            &[0.0, 0.0],
            &[100.0, 120.0],
            &[0; 2],
            &[0; 2],
        );
        let mut c = RectChart::default();
        let mut m = Mock::default();
        let mut alloc = ids();
        c.set_rects(&mut m, &mut alloc, &p, 1);
        // 120 * 1.1 = 132; target 7 (h 350) -> step 20 -> 140
        assert_eq!(c.data.domains(&s, &plot_of(350.0)).1, (0.0, 140.0));
        // negatives use the data min
        let p = pack_rects(&[0.0], &[1.0], &[-10.0], &[20.0], &[0], &[0]);
        c.set_rects(&mut m, &mut alloc, &p, 1);
        assert_eq!(c.data.domains(&s, &plot_of(300.0)).1.0, -10.0);
        // explicit min / max are respected, not forced to 0
        let mut s2 = s.clone();
        s2.y.min = Some(5.0);
        s2.y.max = Some(30.0);
        assert_eq!(c.data.domains(&s2, &plot_of(300.0)).1, (5.0, 30.0));
        // x spec wins over the data extent
        s2.x.min = Some(-2.0);
        assert_eq!(c.data.domains(&s2, &plot_of(300.0)).0, (-2.0, 1.0));
    }

    #[test]
    fn category_domain_ticks_and_reversed_y() {
        let mut s = spec("bar category linear");
        s.categories = Some(vec!["a".into(), "b".into(), "c".into()]);
        s.margins = Some(Margins {
            top: 0.0,
            right: 0.0,
            bottom: 0.0,
            left: 0.0,
        });
        let c = RectChart::default();
        let plot = plot_of(300.0);
        let (xd, _) = c.data.domains(&s, &plot);
        assert_eq!(xd, (-0.5, 2.5));
        let l = compute_layout_domains(100.0, 300.0, Some(&s), xd, None);
        let vals: Vec<(f64, f64, Option<&str>)> =
            l.x.ticks
                .iter()
                .map(|t| (t.value, t.px, t.label.as_deref()))
                .collect();
        let want = [
            (0.0, 100.0 / 6.0, "a"),
            (1.0, 50.0, "b"),
            (2.0, 500.0 / 6.0, "c"),
        ];
        assert_eq!(vals.len(), 3);
        for (got, w) in vals.iter().zip(want) {
            assert_eq!((got.0, got.2), (w.0, Some(w.2)));
            assert!((got.1 - w.1).abs() < 1e-9);
        }
        assert_eq!(l.x.domain, [-0.5, 2.5]);

        // horizontal: y category, index 0 on top; x is the value axis (0 .. data max)
        let mut h = spec("bar linear category");
        h.categories = s.categories.clone();
        h.margins = s.margins;
        let (hx, hy) = c.data.domains(&h, &plot);
        assert_eq!(hy, (-0.5, 2.5));
        assert_eq!(hx, (0.0, 1.0));
        let l = compute_layout_domains(100.0, 300.0, Some(&h), hx, Some(hy));
        let px: Vec<f64> = l.y.ticks.iter().map(|t| t.px).collect();
        assert_eq!(px, vec![50.0, 150.0, 250.0]);
        assert_eq!(l.y.ticks[0].label.as_deref(), Some("a"));
    }

    #[test]
    fn horizontal_value_axis_comes_from_x() {
        let mut h = spec("bar linear category");
        h.categories = Some(vec!["US".into(), "DE".into()]);
        let p = pack_rects(
            &[0.0, 0.0],
            &[10.0, 5.0],
            &[-0.4, 0.6],
            &[0.4, 1.4],
            &[0; 2],
            &[0; 2],
        );
        let mut c = RectChart::default();
        c.set_rects(&mut Mock::default(), &mut ids(), &p, 1);
        let (xd, yd) = c.data.domains(&h, &plot_of(100.0));
        assert_eq!(yd, (-0.5, 1.5));
        assert_eq!(xd.0, 0.0);
        assert!(xd.1 >= 10.0);
    }

    #[test]
    fn upload_capacity_and_reuse() {
        let mut c = RectChart::default();
        let mut m = Mock::default();
        let mut alloc = ids();
        let p = pack_rects(&[0.0], &[1.0], &[0.0], &[1.0], &[0], &[0]);
        c.set_rects(&mut m, &mut alloc, &p, 1);
        assert_eq!(m.allocs, vec![(1, 256 * 24, 24)]);
        // within capacity: one range write from 0, same buffer
        c.set_rects(&mut m, &mut alloc, &p, 1);
        assert_eq!(m.ranges, vec![(1, 0, 24)]);
        // above capacity: re-alloc (same id), pow2 capacity
        let n = 300;
        let xs: Vec<f64> = (0..n).map(|i| i as f64).collect();
        let xe: Vec<f64> = (0..n).map(|i| i as f64 + 0.5).collect();
        let ys = vec![1.0f32; n];
        let y0 = vec![0.0f32; n];
        let p = pack_rects(&xs, &xe, &y0, &ys, &vec![0; n], &vec![0; n]);
        c.set_rects(&mut m, &mut alloc, &p, 1);
        assert_eq!(c.capacity(), 512);
        assert_eq!(m.allocs.last().unwrap(), &(1, 512 * 24, n * 24));
        // empty chart: nothing drawn
        c.set_rects(
            &mut m,
            &mut alloc,
            &pack_rects(&[], &[], &[], &[], &[], &[]),
            0,
        );
        let ctx = ctx(false);
        assert!(c.draw_calls(PipelineId(0), &ctx).is_empty());
    }

    fn ctx(log: bool) -> PlotCtx {
        PlotCtx {
            kind: Kind::Bar,
            log,
            xdomain: (0.0, 10.0),
            ydomain: (0.0, 10.0),
            plot: Rect {
                x: 0.0,
                y: 0.0,
                w: 100.0,
                h: 100.0,
            },
            scale: (1.0, 1.0),
            buf: (100, 100),
            line_width_css: 0.0,
            dash_from_x: None,
        }
    }

    #[test]
    fn draw_call_uniforms_and_highlight() {
        let mut c = RectChart::default();
        let p = rects1();
        c.set_rects(&mut Mock::default(), &mut ids(), &p, 2);
        let call = &c.draw_calls(PipelineId(7), &ctx(false))[0];
        assert_eq!((call.vertex_count, call.instance_count), (4, 1));
        assert_eq!(call.pipeline, PipelineId(7));
        assert_eq!(call.scissor, Some([0, 0, 100, 100]));
        assert_eq!(call.uniforms[11] as u32, 0);
        assert_eq!(call.uniforms[12], -1.0);
        c.set_highlight(1);
        let call = &c.draw_calls(PipelineId(7), &ctx(true))[0];
        assert_eq!(call.uniforms[11] as u32, FLAG_LOG | 2);
        assert_eq!(call.uniforms[12], 1.0);
        // out of range = none
        c.set_highlight(2);
        assert_eq!(c.highlight(), None);
        c.set_highlight(-1);
        assert_eq!(c.highlight(), None);
        // x domain is relative to the origin (2.0 here: domain 0..10 becomes -2..8)
        assert_eq!(&call.uniforms[0..2], &[-2.0, 8.0]);
    }

    #[test]
    fn hidden_series_are_compacted_and_domains_follow() {
        let mut be = Mock::default();
        let mut c = RectChart::default();
        let p = pack_rects(
            &[0.0, 0.0, 1.0, 1.0],
            &[1.0, 1.0, 2.0, 2.0],
            &[0.0, 0.0, 0.0, 0.0],
            &[5.0, 50.0, 6.0, 60.0],
            &[0; 4],
            &[0, 1, 0, 1],
        );
        c.set_rects(&mut be, &mut ids(), &p, 2);
        assert_eq!((c.data.n, c.data.y_max), (4, 60.0));
        c.set_hidden(&mut be, &[0, 1]);
        assert_eq!((c.data.n, c.data.y_max, c.data.x_max), (2, 6.0, 2.0));
        let call = &c.draw_calls(PipelineId(1), &ctx(false))[0];
        assert_eq!(call.instance_count, 2);
        // the visible instances are the series-0 ones, in order
        let b = &be.bufs[&1];
        assert_eq!(f32s(&b[8..16]), vec![0.0, 5.0]);
        assert_eq!(f32s(&b[32..40]), vec![0.0, 6.0]);
        // hiding everything is ignored; clearing the mask restores
        c.set_hidden(&mut be, &[1, 1]);
        assert_eq!(c.data.n, 4);
        c.set_hidden(&mut be, &[]);
        assert_eq!((c.data.n, c.data.y_max), (4, 60.0));
        assert_eq!(f32s(&be.bufs[&1][8..16]), vec![0.0, 5.0]);
        assert_eq!(f32s(&be.bufs[&1][32..40]), vec![0.0, 50.0]);
        // a new data set resets the mask
        c.set_hidden(&mut be, &[1, 0]);
        c.set_rects(&mut be, &mut ids(), &p, 2);
        assert_eq!(c.data.n, 4);
    }
}
