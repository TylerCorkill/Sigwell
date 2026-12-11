//! Primitive L (T24): line and area charts. Columnar input, f32 packing relative to an f64 origin,
//! live appends without re-uploading, plus the draw-call plan for the two pipelines.
//!
//! Everything here is plain Rust (no JS types), so it is `cargo test`able; GPU access goes through
//! `backend::Backend`.

use super::uniforms::*;
use super::{PlotCtx, add_uploaded, next_pow2};
use crate::backend::*;
use crate::frame::{Kind, Rect, XSpec, YSpec, YType};
use crate::scale::{log_domain, y_domain};

/// Replaces NaN / +-Infinity in `y`. Shaders treat `abs(y) > 1.0e38` as "missing".
pub const MISSING: f32 = 3.0e38;
pub const MAX_SERIES: usize = 32;
pub const MAX_POINTS: usize = 1_000_000;
pub const MIN_CAPACITY: usize = 1024;
pub const LINE_STRIDE: u64 = 8;
pub const AREA_STRIDE: u64 = 12;
pub const DEFAULT_LINE_WIDTH: f64 = 2.0;

/// Point capacity for `n` points: `max(1024, next_pow2(2n))`.
pub fn capacity_for(n: usize) -> usize {
    MIN_CAPACITY.max(next_pow2(2 * n))
}

pub fn sanitize(y: f32) -> f32 {
    if y.is_finite() { y } else { MISSING }
}

/// What the GPU side has to do after a data change.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Upload {
    /// Nothing changed (zero-length append).
    None,
    /// Write only points `from .. from + count` (`count * 8` bytes per series).
    Range { from: usize, count: usize },
    /// Re-allocate and upload everything (set, first append, capacity growth, compaction).
    Full,
}

/// Where a line is solid and where it is dashed (segment indices; segment `i` joins points `i` and `i + 1`).
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct DashSplit {
    /// Solid segments `0 .. solid`.
    pub solid: u32,
    /// Dashed segments `dashed_from .. dashed_from + dashed`.
    pub dashed_from: u32,
    pub dashed: u32,
}

/// `n` points, `k` = first index with `x >= dashFromX`. Every segment that ends at or after point `k` is dashed, so
/// the segment leading into the open bucket is dashed too (the open bucket is usually the last point, so dashing only
/// segments that *start* at `k` would dash nothing). A single point is always one solid dot.
pub fn dash_split(n: usize, k: usize) -> DashSplit {
    if n < 2 {
        return DashSplit {
            solid: n as u32,
            dashed_from: 0,
            dashed: 0,
        };
    }
    let segs = n - 1;
    // Segment `i` joins points `i` and `i + 1`: the first one ending at point `k` is `k - 1`.
    let first = k.saturating_sub(1).min(segs);
    DashSplit {
        solid: first as u32,
        dashed_from: first as u32,
        dashed: (segs - first) as u32,
    }
}

/// Area vertices for points `from .. from + count`: `[x, y, top]` twice per point (top = 1.0, bottom = 0.0).
/// A gap point's top vertex also gets `top = 0.0`, so the fill drops to the baseline there.
pub fn area_vertices(points: &[f32], from: usize, count: usize) -> Vec<f32> {
    let mut v = Vec::with_capacity(count * 6);
    for i in from..from + count {
        let (x, y) = (points[2 * i], points[2 * i + 1]);
        let top = if y.abs() > 1.0e38 { 0.0 } else { 1.0 };
        v.extend_from_slice(&[x, y, top, x, y, 0.0]);
    }
    v
}

/// CPU copy of the columns (the source of truth for GPU re-uploads and for the overlay's x domain).
pub struct LineData {
    /// f64 x of the first stored point; stored x are `(x - origin) as f32`.
    pub origin: f64,
    /// Absolute x, shared by every series.
    pub xs: Vec<f64>,
    /// Per series `[x0, y0, x1, y1, ...]` (x relative to `origin`, y with `MISSING` for gaps).
    pub points: Vec<Vec<f32>>,
    pub colors: Vec<u32>,
    /// Point capacity of the GPU buffers.
    pub cap: usize,
    pub y_min: f64,
    pub y_max: f64,
    /// Smallest finite value > 0 (log axes).
    pub y_min_pos: f64,
    /// Number of times a full upload was required (tests, diagnostics).
    pub full_uploads: u32,
    /// Per series, true = hidden by the legend (T26). Empty = none hidden. Reset by `set`.
    pub hidden: Vec<bool>,
}

impl Default for LineData {
    fn default() -> Self {
        Self {
            origin: 0.0,
            xs: Vec::new(),
            points: Vec::new(),
            colors: Vec::new(),
            cap: MIN_CAPACITY,
            y_min: f64::INFINITY,
            y_max: f64::NEG_INFINITY,
            y_min_pos: f64::INFINITY,
            full_uploads: 0,
            hidden: Vec::new(),
        }
    }
}

fn check_sorted(x: &[f64], prefix: &str) -> Result<(), String> {
    for i in 0..x.len() {
        let ok = if i == 0 {
            x[0].is_finite()
        } else {
            x[i] >= x[i - 1]
        };
        if !ok {
            return Err(format!("{prefix}: x not sorted at index {i}"));
        }
    }
    Ok(())
}

/// The `set_columns` checks, in the order of the ticket's table (the chart-kind check comes last, in `Renderer`).
pub fn validate_columns(x: &[f64], ys: &[&[f32]], colors: &[u32]) -> Result<(), String> {
    if ys.is_empty() {
        return Err("columns: no series".into());
    }
    if ys.len() > MAX_SERIES {
        return Err("columns: more than 32 series".into());
    }
    if ys.len() != colors.len() {
        return Err("columns: y/keys/colors length mismatch".into());
    }
    for (i, y) in ys.iter().enumerate() {
        if y.len() != x.len() {
            return Err(format!("columns: y[{i}] length != x length"));
        }
    }
    if x.len() > MAX_POINTS {
        return Err("columns: more than 1000000 points".into());
    }
    check_sorted(x, "columns")
}

impl LineData {
    pub fn n(&self) -> usize {
        self.xs.len()
    }

    pub fn series_count(&self) -> usize {
        self.points.len()
    }

    /// True once `set` succeeded (even with zero points).
    pub fn has_columns(&self) -> bool {
        !self.points.is_empty()
    }

    fn track(&mut self, y: f32) {
        if y.abs() > 1.0e38 {
            return;
        }
        let y = y as f64;
        self.y_min = self.y_min.min(y);
        self.y_max = self.y_max.max(y);
        if y > 0.0 {
            self.y_min_pos = self.y_min_pos.min(y);
        }
    }

    fn push(&mut self, series: usize, x: &[f64], y: &[f32]) {
        let origin = self.origin;
        let pts = &mut self.points[series];
        pts.reserve(x.len() * 2);
        for (xi, yi) in x.iter().zip(y) {
            pts.push((xi - origin) as f32);
            pts.push(sanitize(*yi));
        }
        for yi in y {
            self.track(sanitize(*yi));
        }
    }

    /// Replaces everything. Does not check the chart kind (the caller does).
    pub fn set(&mut self, x: &[f64], ys: &[&[f32]], colors: &[u32]) -> Result<(), String> {
        validate_columns(x, ys, colors)?;
        *self = LineData {
            origin: x.first().copied().unwrap_or(0.0),
            xs: x.to_vec(),
            points: vec![Vec::new(); ys.len()],
            colors: colors.to_vec(),
            cap: capacity_for(x.len()),
            full_uploads: 1,
            ..LineData::default()
        };
        for (i, y) in ys.iter().enumerate() {
            self.push(i, x, y);
        }
        Ok(())
    }

    /// Appends points (same series count, `x[0] >= last x`). The returned `Upload` says what to send to the GPU;
    /// the first append into an empty chart sets `origin = x[0]` and counts as a normal first upload.
    pub fn append(&mut self, x: &[f64], ys: &[&[f32]]) -> Result<Upload, String> {
        if !self.has_columns() {
            return Err("append: no columns set".into());
        }
        if ys.len() != self.points.len() {
            return Err("append: series count mismatch".into());
        }
        for (i, y) in ys.iter().enumerate() {
            if y.len() != x.len() {
                return Err(format!("append: y[{i}] length != x length"));
            }
        }
        if let (Some(&last), Some(&first)) = (self.xs.last(), x.first()) {
            if first < last {
                return Err("append: x before last point".into());
            }
        }
        check_sorted(x, "append")?;
        if self.n() + x.len() > MAX_POINTS {
            return Err("append: more than 1000000 points".into());
        }
        if x.is_empty() {
            return Ok(Upload::None);
        }

        let was_empty = self.xs.is_empty();
        if was_empty {
            self.origin = x[0];
        }
        let from = self.n();
        for (i, y) in ys.iter().enumerate() {
            self.push(i, x, y);
        }
        self.xs.extend_from_slice(x);

        let n = self.n();
        if was_empty {
            self.cap = capacity_for(n);
            self.full_uploads += 1;
            Ok(Upload::Full)
        } else if n > self.cap {
            self.cap = (2 * self.cap).max(next_pow2(n));
            self.full_uploads += 1;
            Ok(Upload::Full)
        } else {
            Ok(Upload::Range {
                from,
                count: x.len(),
            })
        }
    }

    /// Sliding window compaction (only when `spec.x.window` is set): when the window's lower end is above `x[0]`
    /// and more than half of the stored points lie before it, drop them (keeping one lead-in point so the segment
    /// entering the window is still drawn), reset `origin` and recompute the y extents. Returns true if it ran;
    /// the caller then does a full upload.
    pub fn compact(&mut self, window: Option<f64>) -> bool {
        let Some(w) = window else { return false };
        let n = self.n();
        if n == 0 {
            return false;
        }
        let lo = self.xs[n - 1] - w;
        if lo.is_nan() || lo <= self.xs[0] {
            return false;
        }
        let before = self.xs.partition_point(|&x| x < lo);
        if before * 2 <= n {
            return false;
        }
        let drop = before - 1;
        if drop == 0 {
            return false;
        }
        self.xs.drain(..drop);
        self.origin = self.xs[0];
        let origin = self.origin;
        let (mut y_min, mut y_max, mut y_pos) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY);
        for pts in &mut self.points {
            pts.drain(..drop * 2);
            for (i, x) in self.xs.iter().enumerate() {
                pts[2 * i] = (x - origin) as f32;
                let y = pts[2 * i + 1];
                if y.abs() <= 1.0e38 {
                    let y = y as f64;
                    y_min = y_min.min(y);
                    y_max = y_max.max(y);
                    if y > 0.0 {
                        y_pos = y_pos.min(y);
                    }
                }
            }
        }
        self.y_min = y_min;
        self.y_max = y_max;
        self.y_min_pos = y_pos;
        self.full_uploads += 1;
        true
    }

    /// First index with `x >= dash_from_x`.
    pub fn dash_index(&self, dash_from_x: f64) -> usize {
        self.xs.partition_point(|&x| x < dash_from_x)
    }

    /// Absolute x domain (section 1): `window` -> `[last - window, last]`; else `min` / `max` each used if given and
    /// the missing end taken from the data; one point and no ends -> `x0 +- 0.5`; no points -> `(0, 1)`.
    pub fn x_domain(&self, spec: &XSpec) -> (f64, f64) {
        let n = self.n();
        if n == 0 {
            return (spec.min.unwrap_or(0.0), spec.max.unwrap_or(1.0)).fix();
        }
        let (first, last) = (self.xs[0], self.xs[n - 1]);
        if let Some(w) = spec.window {
            return (last - w, last).fix();
        }
        if n == 1 && spec.min.is_none() && spec.max.is_none() {
            return (first - 0.5, first + 0.5);
        }
        (spec.min.unwrap_or(first), spec.max.unwrap_or(last)).fix()
    }

    pub fn is_hidden(&self, series: usize) -> bool {
        self.hidden.get(series).copied().unwrap_or(false)
    }

    /// Replaces the hidden mask (`1` = hidden). A mask hiding every series is ignored.
    pub fn set_hidden(&mut self, mask: &[u8]) {
        let n = self.series_count();
        let hidden: Vec<bool> = (0..n)
            .map(|i| mask.get(i).copied().unwrap_or(0) != 0)
            .collect();
        self.hidden = if n == 0 || hidden.iter().all(|&h| h) || !hidden.iter().any(|&h| h) {
            Vec::new()
        } else {
            hidden
        };
    }

    /// `(min, max, min > 0)` of the finite y values of the visible series.
    pub fn visible_y_stats(&self) -> (f64, f64, f64) {
        if self.hidden.is_empty() {
            return (self.y_min, self.y_max, self.y_min_pos);
        }
        let (mut lo, mut hi, mut pos) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY);
        for (s, pts) in self.points.iter().enumerate() {
            if self.is_hidden(s) {
                continue;
            }
            for p in pts.chunks_exact(2) {
                let y = p[1];
                if y.abs() > 1.0e38 {
                    continue;
                }
                let y = y as f64;
                lo = lo.min(y);
                hi = hi.max(y);
                if y > 0.0 {
                    pos = pos.min(y);
                }
            }
        }
        (lo, hi, pos)
    }

    pub fn y_domain(&self, spec: &YSpec, target: u32) -> (f64, f64) {
        let (lo, hi, pos) = self.visible_y_stats();
        match spec.ty {
            YType::Linear | YType::Category => y_domain(lo, hi, spec.min, spec.max, target),
            YType::Log => log_domain(pos, hi, spec.min, spec.max),
        }
    }
}

trait FixDomain {
    fn fix(self) -> (f64, f64);
}
impl FixDomain for (f64, f64) {
    /// A zero-width or reversed domain would divide by zero in the shaders.
    fn fix(self) -> (f64, f64) {
        if self.1 > self.0 && self.0.is_finite() && self.1.is_finite() {
            self
        } else if self.0.is_finite() {
            (self.0, self.0 + 1.0)
        } else {
            (0.0, 1.0)
        }
    }
}

fn bytes_of(v: &[f32]) -> &[u8] {
    bytemuck::cast_slice(v)
}

/// `LineData` plus its GPU buffers. All GPU access goes through the `Backend` trait, so context-loss
/// restore (which replays the backend's CPU copies) covers these buffers.
#[derive(Default)]
pub struct LineChart {
    pub data: LineData,
    line_bufs: Vec<BufferId>,
    area_bufs: Vec<BufferId>,
    /// Points in the area buffers (valid only when `area_ready`).
    area_n: usize,
    area_ready: bool,
    highlight: Option<usize>,
}

pub type IdAlloc<'a> = &'a mut dyn FnMut() -> BufferId;

impl LineChart {
    pub fn set_highlight(&mut self, series: i32) {
        self.highlight = if series >= 0 && (series as usize) < self.data.series_count() {
            Some(series as usize)
        } else {
            None
        };
    }

    pub fn highlight(&self) -> Option<usize> {
        self.highlight
    }

    fn release(&mut self, be: &mut dyn Backend) {
        for id in self.line_bufs.drain(..).chain(self.area_bufs.drain(..)) {
            be.destroy_buffer(id);
        }
        self.area_ready = false;
        self.area_n = 0;
    }

    pub fn clear(&mut self, be: &mut dyn Backend) {
        self.release(be);
        self.data = LineData::default();
        self.highlight = None;
    }

    pub fn set_columns(
        &mut self,
        be: &mut dyn Backend,
        alloc: IdAlloc,
        x: &[f64],
        ys: &[&[f32]],
        colors: &[u32],
    ) -> Result<(), String> {
        let mut next = LineData::default();
        next.set(x, ys, colors)?;
        self.data = next;
        if self
            .highlight
            .is_some_and(|h| h >= self.data.series_count())
        {
            self.highlight = None;
        }
        self.upload_full(be, alloc);
        Ok(())
    }

    pub fn append_columns(
        &mut self,
        be: &mut dyn Backend,
        alloc: IdAlloc,
        x: &[f64],
        ys: &[&[f32]],
        window: Option<f64>,
    ) -> Result<bool, String> {
        let mut up = self.data.append(x, ys)?;
        if up == Upload::None {
            return Ok(false);
        }
        if self.data.compact(window) {
            up = Upload::Full;
        }
        match up {
            Upload::Full => self.upload_full(be, alloc),
            Upload::Range { from, count } => self.upload_range(be, from, count),
            Upload::None => {}
        }
        Ok(true)
    }

    /// Runs the window compaction after `set_spec`. Returns true when the picture changed.
    pub fn compact(&mut self, be: &mut dyn Backend, alloc: IdAlloc, window: Option<f64>) -> bool {
        if self.data.compact(window) {
            self.upload_full(be, alloc);
            true
        } else {
            false
        }
    }

    fn upload_full(&mut self, be: &mut dyn Backend, alloc: IdAlloc) {
        let count = self.data.series_count();
        // New series set: drop buffers of the old one; the area buffers are rebuilt lazily.
        for id in self.area_bufs.drain(..) {
            be.destroy_buffer(id);
        }
        self.area_ready = false;
        self.area_n = 0;
        while self.line_bufs.len() > count {
            be.destroy_buffer(self.line_bufs.pop().unwrap());
        }
        while self.line_bufs.len() < count {
            self.line_bufs.push(alloc());
        }
        let cap_bytes = self.data.cap * LINE_STRIDE as usize;
        for (id, pts) in self.line_bufs.iter().zip(&self.data.points) {
            be.alloc_buffer(*id, cap_bytes, bytes_of(pts));
            add_uploaded(pts.len() as u64 * 4);
        }
    }

    fn upload_range(&mut self, be: &mut dyn Backend, from: usize, count: usize) {
        for (id, pts) in self.line_bufs.iter().zip(&self.data.points) {
            let bytes = bytes_of(&pts[2 * from..2 * (from + count)]);
            be.write_buffer_range(*id, from as u64 * LINE_STRIDE, bytes);
            add_uploaded(bytes.len() as u64);
        }
        if self.area_ready {
            for (id, pts) in self.area_bufs.iter().zip(&self.data.points) {
                let v = area_vertices(pts, from, count);
                be.write_buffer_range(*id, from as u64 * 2 * AREA_STRIDE, bytes_of(&v));
                add_uploaded(v.len() as u64 * 4);
            }
            self.area_n = self.data.n();
        }
    }

    /// Builds the area buffers the first time a frame needs them (from the CPU point copy).
    pub fn ensure_area(&mut self, be: &mut dyn Backend, alloc: IdAlloc) {
        if self.area_ready {
            return;
        }
        let n = self.data.n();
        while self.area_bufs.len() < self.data.series_count() {
            self.area_bufs.push(alloc());
        }
        let cap_bytes = self.data.cap * 2 * AREA_STRIDE as usize;
        for (id, pts) in self.area_bufs.iter().zip(&self.data.points) {
            let v = area_vertices(pts, 0, n);
            be.alloc_buffer(*id, cap_bytes, bytes_of(&v));
            add_uploaded(v.len() as u64 * 4);
        }
        self.area_ready = true;
        self.area_n = n;
    }

    /// Hides series (T26 legend); see `LineData::set_hidden`.
    pub fn set_hidden(&mut self, mask: &[u8]) {
        self.data.set_hidden(mask);
    }

    /// Draw order: the highlighted series last, the rest in series order. Hidden series are skipped.
    fn order(&self) -> Vec<usize> {
        let mut o: Vec<usize> = (0..self.data.series_count())
            .filter(|i| Some(*i) != self.highlight && !self.data.is_hidden(*i))
            .collect();
        o.extend(self.highlight.filter(|h| !self.data.is_hidden(*h)));
        o
    }

    /// Draw calls for one frame: all area fills first (area kind only), then all lines.
    /// `ensure_area` must have been called for `Kind::Area`.
    pub fn draw_calls(&self, pipes: &LinePipelines, ctx: &PlotCtx) -> Vec<DrawCall> {
        let n = self.data.n();
        let mut calls = Vec::new();
        if n == 0 || self.line_bufs.len() != self.data.series_count() {
            return calls;
        }
        let Some(scissor) = ctx.scissor() else {
            return calls;
        };
        let u = ctx.uniforms(self.data.origin);
        let log_flag = if ctx.log { FLAG_LOG } else { 0 };
        let order = self.order();
        let dim = |i: usize| self.highlight.is_some() && self.highlight != Some(i);

        if ctx.kind == Kind::Area && self.area_ready && self.area_n == n {
            for &i in &order {
                let alpha = AREA_ALPHA * if dim(i) { DIM_ALPHA } else { 1.0 };
                calls.push(DrawCall {
                    pipeline: pipes.area,
                    buffers: vec![(0, self.area_bufs[i], 0)],
                    uniforms: pack(&u, log_flag, premultiplied(self.data.colors[i], alpha)),
                    vertex_count: 2 * n as u32,
                    instance_count: 1,
                    scissor: Some(scissor),
                });
            }
        }

        let split = match ctx.dash_from_x {
            Some(v) => dash_split(n, self.data.dash_index(v)),
            None => dash_split(n, n),
        };
        for &i in &order {
            let id = self.line_bufs[i];
            let flags = log_flag | if dim(i) { FLAG_DIMMED } else { 0 };
            let color = premultiplied(self.data.colors[i], 1.0);
            let mut line = |first: u32, instances: u32, extra: u32| {
                if instances == 0 {
                    return;
                }
                calls.push(DrawCall {
                    pipeline: pipes.line,
                    buffers: vec![
                        (0, id, first as u64 * LINE_STRIDE),
                        (
                            1,
                            id,
                            if n == 1 {
                                0
                            } else {
                                (first as u64 + 1) * LINE_STRIDE
                            },
                        ),
                    ],
                    uniforms: pack(&u, flags | extra, color),
                    vertex_count: 4,
                    instance_count: instances,
                    scissor: Some(scissor),
                });
            };
            line(0, split.solid, 0);
            line(split.dashed_from, split.dashed, FLAG_DASHED);
        }
        calls
    }
}

#[derive(Copy, Clone, Debug)]
pub struct LinePipelines {
    pub line: PipelineId,
    pub area: PipelineId,
}

const LINE_ATTRS_0: &[VertexAttr] = &[VertexAttr {
    location: 0,
    format: VertexFormat::F32x2,
    offset: 0,
}];
const LINE_ATTRS_1: &[VertexAttr] = &[VertexAttr {
    location: 1,
    format: VertexFormat::F32x2,
    offset: 0,
}];
const AREA_ATTRS: &[VertexAttr] = &[
    VertexAttr {
        location: 0,
        format: VertexFormat::F32x2,
        offset: 0,
    },
    VertexAttr {
        location: 1,
        format: VertexFormat::F32,
        offset: 8,
    },
];

/// Two bindings of the same point buffer, `p0` at offset 0 and `p1` at offset 8 (set per draw call).
pub const LINE_PIPELINE: PipelineDesc = PipelineDesc {
    label: "line",
    wgsl: include_str!("../../shaders/line.wgsl"),
    glsl_vert: include_str!("../../shaders/line.vert.glsl"),
    glsl_frag: include_str!("../../shaders/line.frag.glsl"),
    buffers: &[
        VertexBufferLayout {
            slot: 0,
            stride: LINE_STRIDE as u32,
            step: StepMode::Instance,
            attrs: LINE_ATTRS_0,
        },
        VertexBufferLayout {
            slot: 1,
            stride: LINE_STRIDE as u32,
            step: StepMode::Instance,
            attrs: LINE_ATTRS_1,
        },
    ],
    topology: Topology::TriangleStrip,
};

pub const AREA_PIPELINE: PipelineDesc = PipelineDesc {
    label: "area",
    wgsl: include_str!("../../shaders/area.wgsl"),
    glsl_vert: include_str!("../../shaders/area.vert.glsl"),
    glsl_frag: include_str!("../../shaders/area.frag.glsl"),
    buffers: &[VertexBufferLayout {
        slot: 0,
        stride: AREA_STRIDE as u32,
        step: StepMode::Vertex,
        attrs: AREA_ATTRS,
    }],
    topology: Topology::TriangleStrip,
};

/// Plot rect in CSS px to a scissor rect in drawing-buffer pixels (y from the top): `x, y` floored,
/// `w, h` ceiled, clamped to the buffer. `None` when empty.
pub fn scissor_rect(plot: Rect, scale: (f64, f64), buf: (u32, u32)) -> Option<[u32; 4]> {
    let x = (plot.x * scale.0).floor().max(0.0);
    let y = (plot.y * scale.1).floor().max(0.0);
    let w = (plot.w * scale.0).ceil();
    let h = (plot.h * scale.1).ceil();
    let (bw, bh) = (buf.0 as f64, buf.1 as f64);
    if x >= bw || y >= bh {
        return None;
    }
    let (w, h) = (w.min(bw - x), h.min(bh - y));
    if w < 1.0 || h < 1.0 {
        return None;
    }
    Some([x as u32, y as u32, w as u32, h as u32])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::XType;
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

    fn f32s(b: &[u8]) -> Vec<f32> {
        bytemuck::cast_slice::<u8, f32>(b).to_vec()
    }

    fn data(x: &[f64], ys: &[&[f32]]) -> LineData {
        let mut d = LineData::default();
        d.set(x, ys, &vec![0xff0000ff; ys.len()]).unwrap();
        d
    }

    #[test]
    fn origin_subtraction_keeps_ms_epoch_precise() {
        let t0 = 1.7e12;
        let d = data(&[t0, t0 + 60_000.0, t0 + 120_000.0], &[&[1.0, 2.0, 3.0]]);
        assert_eq!(d.origin, t0);
        assert_eq!(d.points[0], vec![0.0, 1.0, 60_000.0, 2.0, 120_000.0, 3.0]);
    }

    #[test]
    fn nan_and_infinity_become_the_sentinel_and_skip_extents() {
        let d = data(
            &[0.0, 1.0, 2.0, 3.0],
            &[&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 4.0]],
        );
        assert_eq!(d.points[0][1], MISSING);
        assert_eq!(d.points[0][3], MISSING);
        assert_eq!(d.points[0][5], MISSING);
        assert_eq!(d.points[0][7], 4.0);
        assert_eq!((d.y_min, d.y_max), (4.0, 4.0));
    }

    #[test]
    fn area_vertices_with_a_gap() {
        let d = data(&[0.0, 1.0, 2.0], &[&[2.0, f32::NAN, 3.0]]);
        let v = area_vertices(&d.points[0], 0, 3);
        assert_eq!(
            v,
            vec![
                0.0, 2.0, 1.0, 0.0, 2.0, 0.0, // point 0: top, bottom
                1.0, MISSING, 0.0, 1.0, MISSING, 0.0, // gap: top = 0 too
                2.0, 3.0, 1.0, 2.0, 3.0, 0.0,
            ]
        );
        // a range builds the same vertices
        assert_eq!(area_vertices(&d.points[0], 2, 1), v[12..]);
    }

    #[test]
    fn capacity_growth_and_a_single_full_upload() {
        assert_eq!(capacity_for(0), 1024);
        assert_eq!(capacity_for(500), 1024);
        assert_eq!(capacity_for(513), 2048);

        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        let x: Vec<f64> = (0..500).map(|i| i as f64).collect();
        let y: Vec<f32> = x.iter().map(|v| *v as f32).collect();
        c.set_columns(&mut be, &mut alloc, &x, &[&y, &y], &[1, 2])
            .unwrap();
        assert_eq!(c.data.cap, 1024);
        assert_eq!(be.allocs.len(), 2);
        assert_eq!(be.allocs[0].1, 1024 * 8);

        // appending within capacity: range writes only
        let ax = [500.0];
        let ay = [1.0f32];
        let before = crate::prim::bytes_uploaded();
        c.append_columns(&mut be, &mut alloc, &ax, &[&ay, &ay], None)
            .unwrap();
        assert_eq!(crate::prim::bytes_uploaded() - before, 16); // 2 series x 1 point x 8 bytes
        assert_eq!(be.allocs.len(), 2);
        assert_eq!(be.ranges.len(), 2);
        assert_eq!(be.ranges[0].1, 500 * 8);

        // 600 more points: 1101 > 1024 -> capacity 2048 with exactly one full upload
        let bx: Vec<f64> = (0..600).map(|i| 501.0 + i as f64).collect();
        let by = vec![1.0f32; 600];
        let full_before = c.data.full_uploads;
        c.append_columns(&mut be, &mut alloc, &bx, &[&by, &by], None)
            .unwrap();
        assert_eq!(c.data.cap, 2048);
        assert_eq!(c.data.full_uploads, full_before + 1);
        assert_eq!(be.allocs.len(), 4); // one new allocation per series
        assert_eq!(be.allocs[2].1, 2048 * 8);
        assert_eq!(be.ranges.len(), 2); // no range writes for the growth append
        // and the GPU copy holds all 1101 points
        assert_eq!(f32s(&be.bufs[&1])[2 * 1100 + 1], 1.0);
        assert_eq!(c.data.n(), 1101);
    }

    #[test]
    fn append_uploads_only_new_bytes_for_20_series() {
        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        let x: Vec<f64> = (0..1000).map(|i| i as f64).collect();
        let y = vec![1.0f32; 1000];
        let ys: Vec<&[f32]> = (0..20).map(|_| y.as_slice()).collect();
        c.set_columns(&mut be, &mut alloc, &x, &ys, &[0; 20])
            .unwrap();
        let (ax, ay) = ([1000.0], [2.0f32]);
        let ays: Vec<&[f32]> = (0..20).map(|_| ay.as_slice()).collect();
        let before = crate::prim::bytes_uploaded();
        c.append_columns(&mut be, &mut alloc, &ax, &ays, None)
            .unwrap();
        assert_eq!(crate::prim::bytes_uploaded() - before, 160);
    }

    #[test]
    fn area_buffers_are_lazy_and_follow_appends() {
        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        c.set_columns(&mut be, &mut alloc, &[0.0, 1.0], &[&[1.0, 2.0]], &[0])
            .unwrap();
        assert_eq!(be.allocs.len(), 1); // line only
        c.ensure_area(&mut be, &mut alloc);
        assert_eq!(be.allocs.len(), 2);
        assert_eq!(be.allocs[1].1, 1024 * 2 * 12);
        assert_eq!(be.allocs[1].2, 2 * 2 * 12);
        c.append_columns(&mut be, &mut alloc, &[2.0], &[&[3.0]], None)
            .unwrap();
        // one line range + one area range (2 vertices x 12 bytes) at point 2
        assert!(be.ranges.contains(&(1, 16, 8)));
        assert!(be.ranges.contains(&(2, 48, 24)));
    }

    #[test]
    fn compaction_resets_origin_and_drops_points_before_the_window() {
        let mut d = data(
            &(0..10).map(|i| 1000.0 + i as f64).collect::<Vec<_>>(),
            &[&[5.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 9.0]],
        );
        assert!(!d.compact(None));
        assert!(!d.compact(Some(100.0))); // window covers everything
        // window 3: lower end 1006; 6 of 10 points lie before it (> half)
        assert!(d.compact(Some(3.0)));
        // one lead-in point (x = 1005) is kept so the segment entering the window still draws
        assert_eq!(d.xs, vec![1005.0, 1006.0, 1007.0, 1008.0, 1009.0]);
        assert_eq!(d.origin, 1005.0);
        assert_eq!(d.points[0][0], 0.0);
        assert_eq!(d.points[0][2], 1.0);
        assert_eq!((d.y_min, d.y_max), (1.0, 9.0)); // the 5.0 is gone
        // exactly half before the lower end is not "more than half"
        let mut d2 = data(&[0.0, 1.0, 2.0, 3.0], &[&[1.0; 4]]);
        assert!(!d2.compact(Some(1.0)));
    }

    #[test]
    fn append_after_compaction_uses_the_new_origin_and_one_full_upload() {
        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        let x: Vec<f64> = (0..10).map(|i| i as f64).collect();
        c.set_columns(&mut be, &mut alloc, &x, &[&[1.0; 10]], &[0])
            .unwrap();
        let n_allocs = be.allocs.len();
        c.append_columns(&mut be, &mut alloc, &[10.0], &[&[2.0]], Some(3.0))
            .unwrap();
        assert_eq!(c.data.origin, 6.0); // lower end 7, lead-in point x = 6
        assert_eq!(be.allocs.len(), n_allocs + 1);
        assert_eq!(f32s(&be.bufs[&1])[..2], [0.0, 1.0]);
    }

    #[test]
    fn running_extents_follow_appends() {
        let mut d = data(&[0.0, 1.0], &[&[2.0, 0.5], &[-3.0, 10.0]]);
        assert_eq!((d.y_min, d.y_max, d.y_min_pos), (-3.0, 10.0, 0.5));
        d.append(&[2.0], &[&[20.0], &[0.25]]).unwrap();
        assert_eq!((d.y_min, d.y_max, d.y_min_pos), (-3.0, 20.0, 0.25));
    }

    #[test]
    fn x_domain_rules() {
        let d = data(&[10.0, 20.0, 30.0], &[&[1.0; 3]]);
        let mut spec = XSpec::new(XType::Linear);
        assert_eq!(d.x_domain(&spec), (10.0, 30.0));
        spec.min = Some(0.0);
        assert_eq!(d.x_domain(&spec), (0.0, 30.0));
        spec.min = None;
        spec.max = Some(100.0);
        assert_eq!(d.x_domain(&spec), (10.0, 100.0));
        spec.window = Some(15.0);
        assert_eq!(d.x_domain(&spec), (15.0, 30.0)); // window wins over min / max
        let one = data(&[5.0], &[&[1.0]]);
        assert_eq!(one.x_domain(&XSpec::new(XType::Time)), (4.5, 5.5));
        let mut with_min = XSpec::new(XType::Time);
        with_min.min = Some(0.0);
        assert_eq!(one.x_domain(&with_min), (0.0, 5.0));
        let empty = data(&[], &[&[]]);
        assert_eq!(empty.x_domain(&XSpec::new(XType::Time)), (0.0, 1.0));
    }

    #[test]
    fn dash_split_indices() {
        let n = 5; // 4 segments
        // dashFromX at or before the first point: the whole line is dashed.
        assert_eq!(
            dash_split(n, 0),
            DashSplit {
                solid: 0,
                dashed_from: 0,
                dashed: 4
            }
        );
        assert_eq!(dash_split(n, 1).dashed, 4);
        // Point 2 is the first open one: segment 1 (points 1 -> 2) and later are dashed.
        assert_eq!(
            dash_split(n, 2),
            DashSplit {
                solid: 1,
                dashed_from: 1,
                dashed: 3
            }
        );
        // The open bucket is the last point (the normal case): only the last segment is dashed.
        assert_eq!(
            dash_split(n, 4),
            DashSplit {
                solid: 3,
                dashed_from: 3,
                dashed: 1
            }
        );
        // dashFromX after every point: all solid.
        assert_eq!(
            dash_split(n, 5),
            DashSplit {
                solid: 4,
                dashed_from: 4,
                dashed: 0
            }
        );
        assert_eq!(dash_split(n, 99).solid, 4);
        assert_eq!(
            dash_split(1, 0),
            DashSplit {
                solid: 1,
                dashed_from: 0,
                dashed: 0
            }
        );
        assert_eq!(dash_split(0, 0).solid, 0);
        let d = data(&[0.0, 10.0, 20.0, 30.0], &[&[1.0; 4]]);
        assert_eq!(d.dash_index(15.0), 2);
        assert_eq!(d.dash_index(-1.0), 0);
        assert_eq!(d.dash_index(1e9), 4);
    }

    #[test]
    fn set_columns_error_strings() {
        let mut d = LineData::default();
        let y = [1.0f32, 2.0];
        let x = [0.0, 1.0];
        let e =
            |d: &mut LineData, x: &[f64], ys: &[&[f32]], c: &[u32]| d.set(x, ys, c).unwrap_err();
        assert_eq!(e(&mut d, &x, &[], &[]), "columns: no series");
        let many: Vec<&[f32]> = (0..33).map(|_| &y[..]).collect();
        assert_eq!(
            e(&mut d, &x, &many, &[0; 33]),
            "columns: more than 32 series"
        );
        assert_eq!(
            e(&mut d, &x, &[&y], &[0, 1]),
            "columns: y/keys/colors length mismatch"
        );
        assert_eq!(
            e(&mut d, &x, &[&y, &y[..1]], &[0, 0]),
            "columns: y[1] length != x length"
        );
        assert_eq!(
            e(&mut d, &[0.0, 2.0, 1.0], &[&[1.0; 3]], &[0]),
            "columns: x not sorted at index 2"
        );
        let big_x = vec![0.0; MAX_POINTS + 1];
        let big_y = vec![0.0f32; MAX_POINTS + 1];
        assert_eq!(
            e(&mut d, &big_x, &[&big_y], &[0]),
            "columns: more than 1000000 points"
        );
        // 32 series is fine
        let ok: Vec<&[f32]> = (0..32).map(|_| &y[..]).collect();
        assert!(d.set(&x, &ok, &[0; 32]).is_ok());
        // a failed set keeps the previous data
        let _ = e(&mut d, &x, &[], &[]);
        assert_eq!(d.series_count(), 32);
        // n = 0 is valid
        assert!(d.set(&[], &[&[]], &[0]).is_ok());
        assert_eq!(d.n(), 0);
    }

    #[test]
    fn append_error_strings_and_empty_chart_origin() {
        let mut d = LineData::default();
        assert_eq!(
            d.append(&[1.0], &[&[1.0]]).unwrap_err(),
            "append: no columns set"
        );
        d.set(&[1.0, 2.0], &[&[1.0, 2.0]], &[0]).unwrap();
        assert_eq!(
            d.append(&[3.0], &[&[1.0], &[2.0]]).unwrap_err(),
            "append: series count mismatch"
        );
        assert_eq!(
            d.append(&[3.0, 4.0], &[&[1.0]]).unwrap_err(),
            "append: y[0] length != x length"
        );
        assert_eq!(
            d.append(&[1.5], &[&[1.0]]).unwrap_err(),
            "append: x before last point"
        );
        assert_eq!(
            d.append(&[3.0, 2.5], &[&[1.0, 1.0]]).unwrap_err(),
            "append: x not sorted at index 1"
        );
        assert_eq!(d.append(&[], &[&[]]).unwrap(), Upload::None);
        assert_eq!(d.n(), 2);
        // equal to the last x is allowed
        assert_eq!(
            d.append(&[2.0], &[&[1.0]]).unwrap(),
            Upload::Range { from: 2, count: 1 }
        );

        // too many points
        let mut big = LineData::default();
        big.set(&vec![0.0; MAX_POINTS], &[&vec![0.0f32; MAX_POINTS]], &[0])
            .unwrap();
        assert_eq!(
            big.append(&[1.0], &[&[1.0]]).unwrap_err(),
            "append: more than 1000000 points"
        );

        // first append into an empty chart: origin = x[0], a full (first) upload
        let mut e = LineData::default();
        e.set(&[], &[&[]], &[0]).unwrap();
        assert_eq!(
            e.append(&[1.7e12, 1.7e12 + 1000.0], &[&[1.0, 2.0]])
                .unwrap(),
            Upload::Full
        );
        assert_eq!(e.origin, 1.7e12);
        assert_eq!(e.points[0], vec![0.0, 1.0, 1000.0, 2.0]);
    }

    fn ctx(kind: Kind, dash: Option<f64>) -> PlotCtx {
        PlotCtx {
            kind,
            log: false,
            xdomain: (0.0, 1.0),
            ydomain: (0.0, 1.0),
            plot: Rect {
                x: 0.0,
                y: 0.0,
                w: 100.0,
                h: 100.0,
            },
            scale: (1.0, 1.0),
            buf: (100, 100),
            line_width_css: 2.0,
            dash_from_x: dash,
        }
    }

    const PIPES: LinePipelines = LinePipelines {
        line: PipelineId(1),
        area: PipelineId(2),
    };

    #[test]
    fn draw_calls_bind_offsets_dash_and_order() {
        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        let x = [0.0, 0.25, 0.5, 0.75, 1.0];
        let y = [0.5f32; 5];
        c.set_columns(
            &mut be,
            &mut alloc,
            &x,
            &[&y, &y, &y],
            &[0xff0000ff, 0x00ff00ff, 0x0000ffff],
        )
        .unwrap();

        // solid: one call per series, p1 bound at offset 8
        let calls = c.draw_calls(&PIPES, &ctx(Kind::Line, None));
        assert_eq!(calls.len(), 3);
        assert_eq!(
            calls[0].buffers,
            vec![(0, BufferId(1), 0), (1, BufferId(1), 8)]
        );
        assert_eq!((calls[0].vertex_count, calls[0].instance_count), (4, 4));
        assert_eq!(calls[0].scissor, Some([0, 0, 100, 100]));

        // dash from x = 0.5 -> k = 2: the segment into point 2 is dashed too, so solid 0..1 and dashed 1..4 with
        // offsets 8 / 16
        let calls = c.draw_calls(&PIPES, &ctx(Kind::Line, Some(0.5)));
        assert_eq!(calls.len(), 6);
        assert_eq!(calls[0].instance_count, 1);
        assert_eq!(calls[0].uniforms[11] as u32 & FLAG_DASHED, 0);
        assert_eq!(
            calls[1].buffers,
            vec![(0, BufferId(1), 8), (1, BufferId(1), 16)]
        );
        assert_eq!(calls[1].instance_count, 3);
        assert_eq!(calls[1].uniforms[11] as u32 & FLAG_DASHED, FLAG_DASHED);
        // dashFromX = 0 -> only the dashed draw
        assert_eq!(c.draw_calls(&PIPES, &ctx(Kind::Line, Some(0.0))).len(), 3);
        // dashFromX = the last point (the usual open bucket) -> solid 0..3, the last segment dashed
        let calls = c.draw_calls(&PIPES, &ctx(Kind::Line, Some(1.0)));
        assert_eq!(calls.len(), 6);
        assert_eq!((calls[0].instance_count, calls[1].instance_count), (3, 1));
        // beyond the last point -> only the solid draw
        assert_eq!(c.draw_calls(&PIPES, &ctx(Kind::Line, Some(5.0))).len(), 3);

        // highlight: others dimmed, highlighted last
        c.set_highlight(0);
        let calls = c.draw_calls(&PIPES, &ctx(Kind::Line, None));
        assert_eq!(calls[2].buffers[0].1, BufferId(1));
        assert_eq!(calls[2].uniforms[11] as u32 & FLAG_DIMMED, 0);
        assert_eq!(calls[0].uniforms[11] as u32 & FLAG_DIMMED, FLAG_DIMMED);
        c.set_highlight(7);
        assert_eq!(c.highlight(), None);
        c.set_highlight(-1);

        // area: fills first, then lines
        c.ensure_area(&mut be, &mut alloc);
        let calls = c.draw_calls(&PIPES, &ctx(Kind::Area, None));
        assert_eq!(calls.len(), 6);
        assert!(
            calls[..3]
                .iter()
                .all(|c| c.pipeline == PIPES.area && c.vertex_count == 10)
        );
        assert!(calls[3..].iter().all(|c| c.pipeline == PIPES.line));
        assert!((calls[0].uniforms[15] - 0.12).abs() < 1e-6);
    }

    #[test]
    fn single_point_draws_a_dot_and_empty_draws_nothing() {
        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        c.set_columns(&mut be, &mut alloc, &[0.5], &[&[0.5]], &[0xff0000ff])
            .unwrap();
        let calls = c.draw_calls(&PIPES, &ctx(Kind::Line, None));
        assert_eq!(calls.len(), 1);
        assert_eq!(
            calls[0].buffers,
            vec![(0, BufferId(1), 0), (1, BufferId(1), 0)]
        );
        assert_eq!(calls[0].instance_count, 1);
        c.set_columns(&mut be, &mut alloc, &[], &[&[]], &[0])
            .unwrap();
        assert!(c.draw_calls(&PIPES, &ctx(Kind::Line, None)).is_empty());
    }

    #[test]
    fn scissor_rounding_and_clamping() {
        let plot = Rect {
            x: 48.5,
            y: 8.2,
            w: 100.3,
            h: 50.0,
        };
        assert_eq!(
            scissor_rect(plot, (2.0, 2.0), (1000, 1000)),
            Some([97, 16, 201, 100])
        );
        // clamped to the buffer
        assert_eq!(
            scissor_rect(plot, (1.0, 1.0), (100, 40)),
            Some([48, 8, 52, 32])
        );
        let empty = Rect {
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 10.0,
        };
        assert_eq!(scissor_rect(empty, (1.0, 1.0), (10, 10)), None);
        let off = Rect {
            x: 500.0,
            y: 0.0,
            w: 10.0,
            h: 10.0,
        };
        assert_eq!(scissor_rect(off, (1.0, 1.0), (100, 100)), None);
    }

    #[test]
    fn hidden_series_skip_drawing_and_domain() {
        let mut be = Mock::default();
        let mut alloc = ids();
        let mut c = LineChart::default();
        let x = [0.0, 1.0, 2.0];
        c.set_columns(
            &mut be,
            &mut alloc,
            &x,
            &[&[1.0, 2.0, 3.0], &[10.0, f32::NAN, 100.0]],
            &[0xff0000ff, 0x00ff00ff],
        )
        .unwrap();
        let spec = YSpec {
            ty: YType::Linear,
            min: None,
            max: None,
        };
        let full = c.data.y_domain(&spec, 5);
        assert!(full.1 >= 100.0);
        c.set_hidden(&[0, 1]);
        assert_eq!(c.draw_calls(&PIPES, &ctx(Kind::Line, None)).len(), 1);
        let d = c.data.y_domain(&spec, 5);
        assert!(d.1 < 10.0, "domain over series 0 only: {d:?}");
        // all hidden is ignored; the empty mask clears
        c.set_hidden(&[1, 1]);
        assert_eq!(c.draw_calls(&PIPES, &ctx(Kind::Line, None)).len(), 2);
        c.set_hidden(&[1, 0]);
        c.set_highlight(0); // hidden series cannot be drawn on top
        assert_eq!(c.draw_calls(&PIPES, &ctx(Kind::Line, None)).len(), 1);
        c.set_hidden(&[]);
        assert_eq!(c.data.y_domain(&spec, 5), full);
        // a new data set resets the mask
        c.set_hidden(&[1, 0]);
        c.set_columns(&mut be, &mut alloc, &x, &[&[1.0; 3], &[2.0; 3]], &[0, 0])
            .unwrap();
        assert!(c.data.hidden.is_empty());
    }
}
