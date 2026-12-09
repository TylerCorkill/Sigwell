//! Uniform block convention for **data primitives** (L in T24; R in T25 and C in T36 reuse it).
//!
//! One 64-byte block = `4 x vec4<f32>`:
//!
//! | slot   | x                              | y                       | z                          | w                                   |
//! |--------|--------------------------------|-------------------------|----------------------------|-------------------------------------|
//! | `v[0]` | domain x0 (relative to origin) | domain x1               | domain y0 (log10 if log)   | domain y1 (log10 if log)            |
//! | `v[1]` | plot x (physical px)           | plot y (px, from top)   | plot w (px)                | plot h (px)                         |
//! | `v[2]` | canvas w (px)                  | canvas h (px)           | line width (px = CSS x dpr)| flags + dpr/16 (see below)          |
//! | `v[3]` | r                              | g                       | b                          | a (premultiplied series colour)     |
//!
//! `v[2].w` carries the flags as a float: bit0 = log y, bit1 = dimmed, bit2 = dashed. Shaders read them
//! with `u32(v[2].w)` / `uint(v[2].w)` (truncation). The **fractional part** is `dpr / 16` (dpr < 16), which
//! the dash pattern needs (`4 * dpr` px on, `4 * dpr` px off) because the block has no spare slot; shaders
//! that need it use `fract(v[2].w) * 16.0`.
//!
//! The area pipeline multiplies the colour alpha by [`AREA_ALPHA`] on the CPU, so `v[3]` is final for it.
//! Colours are premultiplied: `v[3] = (r*a, g*a, b*a, a)`.

pub const FLAG_LOG: u32 = 1;
pub const FLAG_DIMMED: u32 = 2;
pub const FLAG_DASHED: u32 = 4;

/// Area fill opacity relative to the series colour (prototype: `1f` alpha, about 0.12).
pub const AREA_ALPHA: f32 = 0.12;
/// Opacity multiplier for non-highlighted series (applied in the line shader, on the CPU for areas).
pub const DIM_ALPHA: f32 = 0.25;

/// Everything one data draw call needs besides its colour.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct DataUniforms {
    /// `[x0 - origin, x1 - origin, y0, y1]`; y already `log10`'d for log axes.
    pub domain: [f32; 4],
    /// Plot rect in physical px (`x, y` from the canvas top-left).
    pub plot: [f32; 4],
    pub canvas: [f32; 2],
    /// Line width in physical px.
    pub line_width: f32,
    pub dpr: f32,
}

/// Unpremultiplied `0xRRGGBBAA` to premultiplied `[r, g, b, a]` with the alpha scaled by `alpha_mul`.
pub fn premultiplied(rgba: u32, alpha_mul: f32) -> [f32; 4] {
    let c = |shift: u32| ((rgba >> shift) & 0xff) as f32 / 255.0;
    let a = c(0) * alpha_mul;
    [c(24) * a, c(16) * a, c(8) * a, a]
}

pub fn pack(u: &DataUniforms, flags: u32, color: [f32; 4]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    out[0..4].copy_from_slice(&u.domain);
    out[4..8].copy_from_slice(&u.plot);
    out[8] = u.canvas[0];
    out[9] = u.canvas[1];
    out[10] = u.line_width;
    out[11] = flags as f32 + (u.dpr / 16.0).clamp(0.0, 0.999);
    out[12..16].copy_from_slice(&color);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn premultiply_and_flags_roundtrip() {
        let c = premultiplied(0xec4647ff, 1.0);
        assert!((c[0] - 236.0 / 255.0).abs() < 1e-6 && c[3] == 1.0);
        let half = premultiplied(0xff000080, 1.0);
        assert!((half[0] - 128.0 / 255.0).abs() < 1e-6 && (half[3] - 128.0 / 255.0).abs() < 1e-6);
        let area = premultiplied(0x257de0ff, AREA_ALPHA);
        assert!((area[3] - 0.12).abs() < 1e-6 && (area[2] - 224.0 / 255.0 * 0.12).abs() < 1e-6);

        let u = DataUniforms {
            domain: [0.0, 1.0, 2.0, 3.0],
            plot: [4.0, 5.0, 6.0, 7.0],
            canvas: [8.0, 9.0],
            line_width: 4.0,
            dpr: 2.0,
        };
        let p = pack(&u, FLAG_LOG | FLAG_DASHED, c);
        assert_eq!(&p[0..8], &[0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0]);
        assert_eq!(p[10], 4.0);
        assert_eq!(p[11] as u32, 5); // truncation reads the flags
        assert!((p[11].fract() * 16.0 - 2.0).abs() < 1e-5); // fraction carries dpr
        assert_eq!(&p[12..16], &c);
    }
}
