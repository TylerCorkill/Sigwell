//! Axis scales and domain selection. All maths in `f64`.

use crate::ticks::linear_step;

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct LinearScale {
    pub d0: f64,
    pub d1: f64,
    pub r0: f64,
    pub r1: f64,
}

impl LinearScale {
    pub fn new(d0: f64, d1: f64, r0: f64, r1: f64) -> Self {
        Self { d0, d1, r0, r1 }
    }

    pub fn map(&self, v: f64) -> f64 {
        if self.d1 == self.d0 {
            return self.r0;
        }
        self.r0 + (v - self.d0) / (self.d1 - self.d0) * (self.r1 - self.r0)
    }
}

/// Base-10 log scale. Values <= 0 map to NaN (not drawn).
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct LogScale {
    pub d0: f64,
    pub d1: f64,
    pub r0: f64,
    pub r1: f64,
}

impl LogScale {
    pub fn map(&self, v: f64) -> f64 {
        if !(v > 0.0) || !(self.d0 > 0.0) || !(self.d1 > 0.0) || self.d0 == self.d1 {
            return f64::NAN;
        }
        let (l0, l1) = (self.d0.log10(), self.d1.log10());
        self.r0 + (v.log10() - l0) / (l1 - l0) * (self.r1 - self.r0)
    }
}

/// Time scale: linear maths over epoch milliseconds (UTC).
pub type TimeScale = LinearScale;

/// Extend `[min, max]` to multiples of the `ticks_linear` step for `target`.
pub fn nice_domain(min: f64, max: f64, target: u32) -> (f64, f64) {
    if !min.is_finite() || !max.is_finite() || max <= min {
        return (min, max);
    }
    let step = linear_step((max - min) / target.max(1) as f64);
    let lo = (min / step + 1e-9).floor() * step;
    let hi = (max / step - 1e-9).ceil() * step;
    // Remove float noise like 0.30000000000000004.
    let clean = |v: f64| {
        let r = (v / step).round() * step;
        if (r - v).abs() < step * 1e-6 {
            fix(r, step)
        } else {
            v
        }
    };
    (clean(lo), clean(hi))
}

fn fix(v: f64, step: f64) -> f64 {
    let d = (-step.log10().floor() as i32 + 2).clamp(0, 300);
    let f = 10f64.powi(d);
    let r = (v * f).round() / f;
    if r == 0.0 { 0.0 } else { r }
}

/// Y domain for linear axes (see ticket section 5). `None` data bounds mean "no data".
pub fn y_domain(
    data_min: f64,
    data_max: f64,
    spec_min: Option<f64>,
    spec_max: Option<f64>,
    target: u32,
) -> (f64, f64) {
    let no_data = !data_min.is_finite() || !data_max.is_finite();
    let lower = match spec_min {
        Some(v) => v,
        None if no_data => 0.0,
        None if data_min >= 0.0 => 0.0,
        None => data_min,
    };
    let upper = match spec_max {
        Some(v) => v,
        None if no_data => return (0.0, 1.0),
        None => data_max * 1.1,
    };
    if !lower.is_finite() || !upper.is_finite() || upper <= lower {
        return (0.0, 1.0);
    }
    let (nl, nu) = nice_domain(lower, upper, target);
    (
        if spec_min.is_some() { lower } else { nl },
        if spec_max.is_some() { upper } else { nu },
    )
}

/// Domain for a base-10 log axis. `min_positive` is the smallest value > 0 (NaN/<=0 when none).
pub fn log_domain(
    min_positive: f64,
    max: f64,
    spec_min: Option<f64>,
    spec_max: Option<f64>,
) -> (f64, f64) {
    let has_positive = min_positive > 0.0 && min_positive.is_finite();
    let lower = match spec_min {
        Some(v) if v > 0.0 => v,
        _ if has_positive => 10f64.powf(min_positive.log10().floor()),
        _ => return (1.0, 10.0),
    };
    let upper = match spec_max {
        Some(v) if v > 0.0 => v,
        _ if max > 0.0 && max.is_finite() => 10f64.powf(max.log10().ceil()),
        _ => return (1.0, 10.0),
    };
    if upper <= lower {
        (1.0, 10.0)
    } else {
        (lower, upper)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_map() {
        let s = LinearScale::new(0.0, 10.0, 100.0, 200.0);
        assert_eq!(s.map(0.0), 100.0);
        assert_eq!(s.map(5.0), 150.0);
        assert_eq!(s.map(10.0), 200.0);
        // y axes run the other way
        assert_eq!(LinearScale::new(0.0, 1.0, 50.0, 0.0).map(0.25), 37.5);
    }

    #[test]
    fn log_map() {
        let s = LogScale {
            d0: 1.0,
            d1: 100.0,
            r0: 0.0,
            r1: 200.0,
        };
        assert!((s.map(10.0) - 100.0).abs() < 1e-9);
        assert!(s.map(0.0).is_nan());
        assert!(s.map(-5.0).is_nan());
    }

    #[test]
    fn nice_examples() {
        assert_eq!(nice_domain(0.0, 462.0, 5), (0.0, 500.0));
        assert_eq!(nice_domain(-3.0, 17.0, 5), (-5.0, 20.0));
        assert_eq!(nice_domain(0.0, 7.0, 5), (0.0, 8.0));
        assert_eq!(nice_domain(0.0, 0.9, 5), (0.0, 1.0));
        assert_eq!(nice_domain(0.0, 0.3, 5), (0.0, 0.3));
    }

    #[test]
    fn y_domain_no_data() {
        assert_eq!(y_domain(f64::NAN, f64::NAN, None, None, 5), (0.0, 1.0));
        assert_eq!(
            y_domain(f64::INFINITY, f64::NEG_INFINITY, None, None, 5),
            (0.0, 1.0)
        );
        // upper <= lower
        assert_eq!(y_domain(0.0, 0.0, None, None, 5), (0.0, 1.0));
    }

    #[test]
    fn y_domain_counts_start_at_zero_and_pad() {
        // 420 * 1.1 = 462 -> 500
        assert_eq!(y_domain(10.0, 420.0, None, None, 5), (0.0, 500.0));
    }

    #[test]
    fn y_domain_all_negative() {
        // lower = data_min (-20), upper = data_max * 1.1 = -5.5 -> nice (-20, -5)? step 5 -> ceil(-5.5/5)*5 = -5
        let (lo, hi) = y_domain(-20.0, -5.0, None, None, 5);
        assert_eq!(lo, -20.0);
        assert_eq!(hi, -5.0);
        assert!(hi > lo);
    }

    #[test]
    fn y_domain_mixed_sign() {
        let (lo, hi) = y_domain(-3.0, 15.0, None, None, 5);
        assert_eq!((lo, hi), (-5.0, 20.0));
    }

    #[test]
    fn y_domain_spec_respected_not_niced() {
        assert_eq!(
            y_domain(10.0, 420.0, Some(3.0), Some(417.0), 5),
            (3.0, 417.0)
        );
        // only max fixed: lower still starts at zero and is niced
        assert_eq!(y_domain(10.0, 420.0, None, Some(417.0), 5), (0.0, 417.0));
        // only min fixed: upper still gets headroom + nice
        assert_eq!(y_domain(10.0, 420.0, Some(3.0), None, 5), (3.0, 500.0));
        // spec_min above data is allowed
        assert_eq!(
            y_domain(f64::NAN, f64::NAN, Some(2.0), Some(9.0), 5),
            (2.0, 9.0)
        );
    }

    #[test]
    fn log_domain_cases() {
        assert_eq!(log_domain(3.0, 4200.0, None, None), (1.0, 10000.0));
        assert_eq!(log_domain(0.02, 50.0, None, None), (0.01, 100.0));
        assert_eq!(
            log_domain(3.0, 4200.0, Some(2.0), Some(5000.0)),
            (2.0, 5000.0)
        );
        // spec_min <= 0 is ignored
        assert_eq!(log_domain(3.0, 4200.0, Some(0.0), None), (1.0, 10000.0));
        // only zeros/negatives -> (1, 10)
        assert_eq!(log_domain(f64::NAN, 0.0, None, None), (1.0, 10.0));
        assert_eq!(log_domain(0.0, -4.0, None, None), (1.0, 10.0));
    }
}
