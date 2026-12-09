//! Tick selection for linear, log and UTC time axes. Pure `f64` maths, no wasm types.

const EPS: f64 = 1e-9;

/// Step for `ticks_linear`: the smallest {1, 2, 2.5, 5} x 10^k that is >= `span` (relative epsilon 1e-9).
pub fn linear_step(span: f64) -> f64 {
    if !(span > 0.0) || !span.is_finite() {
        return 1.0;
    }
    let k = span.log10().floor() as i32;
    for j in (k - 1)..=(k + 2) {
        for m in [1.0, 2.0, 2.5, 5.0] {
            let c = scale10(m, j);
            if c >= span * (1.0 - EPS) {
                return c;
            }
        }
    }
    scale10(1.0, k + 3)
}

/// `m * 10^j` without the error `powi` has for negative exponents.
fn scale10(m: f64, j: i32) -> f64 {
    if j >= 0 {
        m * 10f64.powi(j)
    } else {
        m / 10f64.powi(-j)
    }
}

/// Number of decimals needed to print multiples of `step` exactly.
fn decimals(step: f64) -> i32 {
    let k = step.log10().floor() as i32;
    let mantissa = step / scale10(1.0, k);
    let extra = if (mantissa - 2.5).abs() < 1e-6 { 1 } else { 0 };
    (extra - k).max(0)
}

fn round_to(v: f64, d: i32) -> f64 {
    let f = 10f64.powi(d.min(300));
    let r = (v * f).round() / f;
    if r == 0.0 { 0.0 } else { r }
}

pub fn ticks_linear(min: f64, max: f64, target: u32) -> Vec<f64> {
    if !min.is_finite() || !max.is_finite() {
        return Vec::new();
    }
    let (min, max) = if min > max { (max, min) } else { (min, max) };
    if min == max {
        return vec![if min == 0.0 { 0.0 } else { min }];
    }
    let target = target.max(1) as f64;
    let step = linear_step((max - min) / target);
    let d = decimals(step);
    let first = (min / step - EPS).ceil() as i64;
    let mut out = Vec::new();
    let mut i = first;
    loop {
        let v = round_to(i as f64 * step, d);
        if v > max + step * EPS {
            break;
        }
        out.push(v);
        i += 1;
        if out.len() > 10_000 {
            break;
        }
    }
    out
}

/// Ticks of a base-10 log axis: every power of ten in `[min, max]`. Empty unless `min > 0`.
pub fn ticks_log(min: f64, max: f64) -> Vec<f64> {
    if !(min > 0.0) || !max.is_finite() || max < min {
        return Vec::new();
    }
    let lo = (min.log10() - EPS).ceil() as i32;
    let hi = (max.log10() + EPS).floor() as i32;
    (lo..=hi).take(400).map(|k| scale10(1.0, k)).collect()
}

// ---- time (UTC) ------------------------------------------------------------

const S: f64 = 1000.0;
const MIN: f64 = 60.0 * S;
const H: f64 = 60.0 * MIN;
const D: f64 = 24.0 * H;

#[derive(Copy, Clone)]
enum Interval {
    /// Fixed length in ms, ticks at `offset + n * len` (epoch aligned unless offset given).
    Fixed {
        len: f64,
        offset: f64,
    },
    Months(i64),
    Years(i64),
}

// 1970-01-05 is the first Monday after the epoch.
const MONDAY_OFFSET: f64 = 4.0 * D;

const INTERVALS: [Interval; 18] = [
    Interval::Fixed {
        len: S,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 5.0 * S,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 15.0 * S,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 30.0 * S,
        offset: 0.0,
    },
    Interval::Fixed {
        len: MIN,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 5.0 * MIN,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 15.0 * MIN,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 30.0 * MIN,
        offset: 0.0,
    },
    Interval::Fixed {
        len: H,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 3.0 * H,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 6.0 * H,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 12.0 * H,
        offset: 0.0,
    },
    Interval::Fixed {
        len: D,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 2.0 * D,
        offset: 0.0,
    },
    Interval::Fixed {
        len: 7.0 * D,
        offset: MONDAY_OFFSET,
    },
    Interval::Months(1),
    Interval::Months(3),
    Interval::Years(1),
];

/// Days since 1970-01-01 -> (year, month 1..=12). Howard Hinnant's civil_from_days.
fn civil_from_days(z: i64) -> (i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m)
}

/// (year, month 1..=12, day 1) -> days since 1970-01-01.
fn days_from_civil(y: i64, m: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Month index counted from year 0 (year * 12 + month - 1) -> epoch ms of the 1st, 00:00 UTC.
fn month_start_ms(index: i64) -> f64 {
    let y = index.div_euclid(12);
    let m = index.rem_euclid(12) + 1;
    days_from_civil(y, m) as f64 * D
}

fn month_index(ms: f64) -> i64 {
    let (y, m) = civil_from_days((ms / D).floor() as i64);
    y * 12 + m - 1
}

/// Ticks of `iv` inside `[min, max]`; returns `None` as soon as there would be more than `limit`.
fn generate(iv: Interval, min: f64, max: f64, limit: usize) -> Option<Vec<f64>> {
    let mut out = Vec::new();
    match iv {
        Interval::Fixed { len, offset } => {
            let first = ((min - offset) / len).ceil();
            let last = ((max - offset) / len).floor();
            if last - first + 1.0 > limit as f64 {
                return None;
            }
            let mut n = first;
            while n <= last {
                out.push(offset + n * len);
                n += 1.0;
            }
        }
        Interval::Months(step) => {
            let mut idx = month_index(min);
            idx -= idx.rem_euclid(step); // step divides 12: snaps to Jan/Apr/Jul/Oct for 3
            loop {
                let t = month_start_ms(idx);
                if t > max {
                    break;
                }
                if t >= min {
                    out.push(t);
                    if out.len() > limit {
                        return None;
                    }
                }
                idx += step;
            }
        }
        Interval::Years(step) => {
            let (y, _) = civil_from_days((min / D).floor() as i64);
            let mut year = y - y.rem_euclid(step);
            loop {
                let t = days_from_civil(year, 1) as f64 * D;
                if t > max {
                    break;
                }
                if t >= min {
                    out.push(t);
                    if out.len() > limit {
                        return None;
                    }
                }
                year += step;
            }
        }
    }
    Some(out)
}

/// Label of an interval as the overlay (T26) expects it in `layout().x.interval`.
fn interval_label(iv: Interval) -> String {
    match iv {
        Interval::Fixed { len, .. } => {
            let (n, unit) = if len < MIN {
                (len / S, "s")
            } else if len < H {
                (len / MIN, "m")
            } else if len < D {
                (len / H, "h")
            } else {
                (len / D, "d")
            };
            format!("{}{unit}", n as i64)
        }
        Interval::Months(n) => format!("{n}mo"),
        Interval::Years(1) => "1y".to_string(),
        Interval::Years(n) => format!("{n}y"),
    }
}

pub fn ticks_time(min_ms: f64, max_ms: f64, target: u32) -> Vec<f64> {
    ticks_time_interval(min_ms, max_ms, target).0
}

/// Ticks plus the interval that was chosen (`1s` .. `1y`, `Ny`); `None` when there are no finite bounds.
pub fn ticks_time_interval(min_ms: f64, max_ms: f64, target: u32) -> (Vec<f64>, Option<String>) {
    if !min_ms.is_finite() || !max_ms.is_finite() {
        return (Vec::new(), None);
    }
    let (min, max) = if min_ms > max_ms {
        (max_ms, min_ms)
    } else {
        (min_ms, max_ms)
    };
    let target = target.max(1) as usize;
    for iv in INTERVALS {
        if let Some(t) = generate(iv, min, max, target) {
            if !t.is_empty() || matches!(iv, Interval::Years(_)) {
                return (t, Some(interval_label(iv)));
            }
        }
    }
    // Every Nth year, N = 2, 5, 10, 20, 50, 100, ...
    for j in 0..10 {
        for m in [1i64, 2, 5] {
            let n = m * 10i64.pow(j);
            if n == 1 {
                continue;
            }
            if let Some(t) = generate(Interval::Years(n), min, max, target) {
                return (t, Some(interval_label(Interval::Years(n))));
            }
        }
    }
    (Vec::new(), None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lin(min: f64, max: f64) -> Vec<f64> {
        ticks_linear(min, max, 5)
    }

    #[test]
    fn linear_table() {
        assert_eq!(lin(0.0, 1.0), vec![0.0, 0.2, 0.4, 0.6, 0.8, 1.0]);
        assert_eq!(lin(0.0, 7.0), vec![0.0, 2.0, 4.0, 6.0]);
        assert_eq!(lin(0.0, 8.0), vec![0.0, 2.0, 4.0, 6.0, 8.0]);
        assert_eq!(lin(0.0, 462.0), vec![0.0, 100.0, 200.0, 300.0, 400.0]);
        assert_eq!(
            lin(0.0, 500.0),
            vec![0.0, 100.0, 200.0, 300.0, 400.0, 500.0]
        );
        assert_eq!(lin(0.0, 130000.0), vec![0.0, 50000.0, 100000.0]);
        assert_eq!(lin(-3.0, 17.0), vec![0.0, 5.0, 10.0, 15.0]);
        assert_eq!(lin(0.001, 0.009), vec![0.002, 0.004, 0.006, 0.008]);
        assert_eq!(lin(0.0, 12.0), vec![0.0, 2.5, 5.0, 7.5, 10.0]);
        assert_eq!(lin(5.0, 5.0), vec![5.0]);
    }

    #[test]
    fn linear_steps() {
        assert_eq!(linear_step(0.2), 0.2);
        assert_eq!(linear_step(1.4), 2.0);
        assert_eq!(linear_step(2.4), 2.5);
        assert_eq!(linear_step(26000.0), 50000.0);
    }

    #[test]
    fn linear_no_float_noise_and_no_negative_zero() {
        // exact equality with the literals proves there is no 0.30000000000000004
        assert_eq!(lin(0.0, 0.3), vec![0.0, 0.1, 0.2, 0.3]);
        assert_eq!(lin(-1.0, 1.0), vec![-1.0, -0.5, 0.0, 0.5, 1.0]);
        let t = lin(-1.0, 1.0);
        assert!(t.iter().all(|v| !(*v == 0.0 && v.is_sign_negative())));
    }

    #[test]
    fn linear_misc() {
        assert_eq!(ticks_linear(17.0, -3.0, 5), lin(-3.0, 17.0)); // swapped
        assert!(ticks_linear(f64::NAN, 1.0, 5).is_empty());
        for (a, b) in [
            (0.0, 1.0),
            (0.0, 7.0),
            (-3.0, 17.0),
            (0.0, 12.0),
            (0.0, 130000.0),
        ] {
            assert!(lin(a, b).len() <= 6);
        }
    }

    #[test]
    fn log_ticks() {
        assert_eq!(
            ticks_log(1.0, 10000.0),
            vec![1.0, 10.0, 100.0, 1000.0, 10000.0]
        );
        assert_eq!(ticks_log(0.01, 1.0), vec![0.01, 0.1, 1.0]);
        assert_eq!(ticks_log(3.0, 4200.0), vec![10.0, 100.0, 1000.0]);
        assert!(ticks_log(0.0, 10.0).is_empty());
    }

    fn ms(y: i64, mo: i64, d: i64, h: i64, mi: i64) -> f64 {
        (days_from_civil(y, mo) + d - 1) as f64 * D + h as f64 * H + mi as f64 * MIN
    }

    #[test]
    fn civil_roundtrip() {
        assert_eq!(days_from_civil(1970, 1), 0);
        assert_eq!(civil_from_days(0), (1970, 1));
        assert_eq!(days_from_civil(2028, 3) - days_from_civil(2028, 2), 29);
        assert_eq!(civil_from_days(days_from_civil(2026, 12)), (2026, 12));
    }

    #[test]
    fn time_leap_day() {
        let t = ticks_time(ms(2028, 2, 28, 0, 0), ms(2028, 3, 2, 0, 0), 5);
        assert_eq!(
            t,
            vec![
                ms(2028, 2, 28, 0, 0),
                ms(2028, 2, 29, 0, 0),
                ms(2028, 3, 1, 0, 0),
                ms(2028, 3, 2, 0, 0)
            ]
        );
    }

    #[test]
    fn time_quarters() {
        let t = ticks_time(ms(2026, 1, 1, 0, 0), ms(2026, 12, 31, 0, 0), 6);
        assert_eq!(
            t,
            vec![
                ms(2026, 1, 1, 0, 0),
                ms(2026, 4, 1, 0, 0),
                ms(2026, 7, 1, 0, 0),
                ms(2026, 10, 1, 0, 0)
            ]
        );
    }

    #[test]
    fn time_five_minutes() {
        let t = ticks_time(ms(2026, 12, 8, 10, 0), ms(2026, 12, 8, 10, 15), 4);
        assert_eq!(
            t,
            vec![
                ms(2026, 12, 8, 10, 0),
                ms(2026, 12, 8, 10, 5),
                ms(2026, 12, 8, 10, 10),
                ms(2026, 12, 8, 10, 15)
            ]
        );
    }

    #[test]
    fn time_mondays() {
        let t = ticks_time(ms(2026, 11, 30, 0, 0), ms(2026, 12, 31, 0, 0), 6);
        assert_eq!(
            t,
            vec![
                ms(2026, 11, 30, 0, 0),
                ms(2026, 12, 7, 0, 0),
                ms(2026, 12, 14, 0, 0),
                ms(2026, 12, 21, 0, 0),
                ms(2026, 12, 28, 0, 0)
            ]
        );
    }

    #[test]
    fn time_two_days_even_epoch_days() {
        let t = ticks_time(ms(2026, 12, 1, 0, 0), ms(2026, 12, 9, 0, 0), 5);
        assert!(!t.is_empty() && t.len() <= 5);
        for v in &t {
            assert_eq!((v / D) % 2.0, 0.0, "tick not on an even epoch day");
        }
    }

    #[test]
    fn time_many_years() {
        let t = ticks_time(ms(1990, 1, 1, 0, 0), ms(2030, 1, 1, 0, 0), 5);
        assert_eq!(t.len(), 5); // every 10 years
        assert_eq!(t[0], ms(1990, 1, 1, 0, 0));
        assert_eq!(t[1], ms(2000, 1, 1, 0, 0));
    }

    #[test]
    fn time_zero_range() {
        assert_eq!(ticks_time(0.0, 1.0, 5), vec![0.0]);
        assert_eq!(ticks_time(0.0, 0.0, 5), vec![0.0]);
        assert!(ticks_time(f64::NAN, 1.0, 5).is_empty());
    }

    #[test]
    fn interval_labels() {
        let iv = |a: f64, b: f64, t| ticks_time_interval(a, b, t).1.unwrap();
        assert_eq!(iv(0.0, 1.0, 5), "1s");
        assert_eq!(iv(0.0, 15.0 * 60_000.0, 4), "5m");
        assert_eq!(iv(0.0, 6.0 * 3_600_000.0, 6), "3h");
        assert_eq!(iv(0.0, 30.0 * 86_400_000.0, 6), "7d");
        assert_eq!(iv(0.0, 4.0 * 365.0 * 86_400_000.0, 5), "1y");
        assert_eq!(iv(0.0, 1_100_000_000_000.0, 5), "10y");
        assert_eq!(interval_label(Interval::Years(10)), "10y");
        assert_eq!(interval_label(Interval::Months(3)), "3mo");
        assert_eq!(
            interval_label(Interval::Fixed {
                len: 12.0 * H,
                offset: 0.0
            }),
            "12h"
        );
        assert_eq!(
            interval_label(Interval::Fixed {
                len: 2.0 * D,
                offset: 0.0
            }),
            "2d"
        );
    }
}
