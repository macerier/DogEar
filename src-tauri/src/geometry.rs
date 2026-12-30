//! Where the window goes, and what is remembered about where it was.

use dogear_core::model::WindowState;

/// Physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct Observation {
    pub minimized: bool,
    pub maximized: bool,
    /// Outer position and inner size.
    pub bounds: Rect,
}

const TITLE: i32 = 32;
const GRAB_WIDTH: i32 = 100;
const GRAB_HEIGHT: i32 = 16;

fn overlap(a: &Rect, b: &Rect) -> (i32, i32) {
    let side = |a0: i32, a1: i32, b0: i32, b1: i32| {
        a0.saturating_add(a1)
            .min(b0.saturating_add(b1))
            .saturating_sub(a0.max(b0))
            .max(0)
    };
    (
        side(a.x, a.width, b.x, b.width),
        side(a.y, a.height, b.y, b.height),
    )
}

/// The saved bounds, brought onto an existing monitor. `areas` are the work areas, the primary
/// one first. A window whose title bar can still be grabbed keeps its position. `min` is the
/// smallest size a window may have; a monitor smaller than that wins.
pub fn place(saved: &WindowState, areas: &[Rect], min: (i32, i32)) -> Option<Rect> {
    if saved.width <= 0 || saved.height <= 0 {
        return None;
    }
    let bounds = Rect {
        x: saved.x,
        y: saved.y,
        width: saved.width,
        height: saved.height,
    };
    let title = Rect {
        height: TITLE,
        ..bounds
    };
    let reachable = areas.iter().any(|area| {
        let (width, height) = overlap(&title, area);
        width >= GRAB_WIDTH && height >= GRAB_HEIGHT
    });
    // `max_by_key` keeps the last of equals, so look from the end to prefer the primary.
    let area = areas.iter().rev().max_by_key(|area| {
        let (width, height) = overlap(&bounds, area);
        i64::from(width) * i64::from(height)
    })?;
    let width = bounds.width.max(min.0).min(area.width);
    let height = bounds.height.max(min.1).min(area.height);
    let (x, y) = if reachable {
        (bounds.x, bounds.y)
    } else {
        (
            bounds.x.min(area.x + area.width - width).max(area.x),
            bounds.y.min(area.y + area.height - height).max(area.y),
        )
    };
    Some(Rect {
        x,
        y,
        width,
        height,
    })
}

/// What to remember after the window was seen like this. A minimised window changes nothing and a
/// maximised one keeps its normal bounds.
pub fn track(previous: Option<&WindowState>, seen: Observation) -> Option<WindowState> {
    let Rect {
        x,
        y,
        width,
        height,
    } = seen.bounds;
    // Windows parks minimised windows at -32000.
    if seen.minimized || width <= 0 || height <= 0 || x <= -32000 || y <= -32000 {
        return None;
    }
    let next = match previous {
        Some(previous) if seen.maximized => WindowState {
            maximized: true,
            ..previous.clone()
        },
        _ => WindowState {
            x,
            y,
            width,
            height,
            maximized: seen.maximized,
        },
    };
    (previous != Some(&next)).then_some(next)
}

/// Where the pointer lies in a window that a drag puts under it, from its outer corner, and
/// what the frame and the title bar add to the inner size. Logical pixels.
const HOLD: (i32, i32) = (80, 15);
const FRAME: (i32, i32) = (16, 39);

/// For a window let go at `point`: its outer position and inner size, with the point on its
/// title bar and all of it in `area`, the work area of the monitor there. `inner` and `min` are
/// logical pixels, everything else physical; `scale` is that of the monitor.
pub fn drop_at(
    point: (i32, i32),
    inner: (f64, f64),
    min: (f64, f64),
    scale: f64,
    area: Rect,
) -> Rect {
    let px = |logical: f64| (logical * scale).round() as i32;
    let frame = (px(FRAME.0.into()), px(FRAME.1.into()));
    let width = px(inner.0.max(min.0)).min(area.width - frame.0);
    let height = px(inner.1.max(min.1)).min(area.height - frame.1);
    let corner =
        |at: i32, start: i32, length: i32, taken: i32| at.min(start + length - taken).max(start);
    Rect {
        x: corner(
            point.0 - px(HOLD.0.into()),
            area.x,
            area.width,
            width + frame.0,
        ),
        y: corner(
            point.1 - px(HOLD.1.into()),
            area.y,
            area.height,
            height + frame.1,
        ),
        width,
        height,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, width: i32, height: i32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    fn saved(x: i32, y: i32, width: i32, height: i32) -> WindowState {
        WindowState {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    const AREAS: [Rect; 2] = [
        Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        },
        Rect {
            x: 1920,
            y: 0,
            width: 1280,
            height: 1000,
        },
    ];

    #[test]
    fn a_reachable_window_stays_put() {
        for bounds in [
            saved(-8, 0, 900, 600),
            saved(2000, 100, 900, 600),
            saved(1500, 10, 900, 600),
        ] {
            let placed = place(&bounds, &AREAS, (0, 0)).unwrap();
            assert_eq!((placed.x, placed.y), (bounds.x, bounds.y));
        }
    }

    #[test]
    fn a_window_off_every_monitor_is_moved_onto_one() {
        assert_eq!(
            place(&saved(-4000, 200, 900, 600), &AREAS, (0, 0)),
            Some(rect(0, 200, 900, 600))
        );
        assert_eq!(
            place(&saved(100, -500, 900, 600), &AREAS, (0, 0)),
            Some(rect(100, 0, 900, 600))
        );
        // The second monitor is gone.
        assert_eq!(
            place(&saved(2400, 100, 900, 600), &AREAS[..1], (0, 0)),
            Some(rect(1020, 100, 900, 600))
        );
    }

    #[test]
    fn an_oversized_window_is_shrunk_and_no_monitor_means_no_placement() {
        assert_eq!(
            place(&saved(0, 0, 9000, 9000), &AREAS, (0, 0)),
            Some(rect(0, 0, 1920, 1040))
        );
        assert_eq!(place(&saved(0, 0, 900, 600), &[], (0, 0)), None);
        assert_eq!(place(&saved(0, 0, 0, 0), &AREAS, (0, 0)), None);
    }

    #[test]
    fn a_window_saved_too_small_is_enlarged_but_never_past_the_monitor() {
        let placed = place(&saved(10, 20, 200, 100), &AREAS, (720, 400));
        assert_eq!(placed, Some(rect(10, 20, 720, 400)));
        let small = [rect(0, 0, 640, 360)];
        let placed = place(&saved(0, 0, 200, 100), &small, (720, 400));
        assert_eq!(placed, Some(rect(0, 0, 640, 360)));
    }

    fn seen(minimized: bool, maximized: bool, bounds: Rect) -> Observation {
        Observation {
            minimized,
            maximized,
            bounds,
        }
    }

    #[test]
    fn tracking_keeps_normal_bounds_and_ignores_minimised() {
        let normal = track(None, seen(false, false, rect(10, 20, 900, 600))).unwrap();
        assert_eq!(normal, saved(10, 20, 900, 600));
        let max = track(Some(&normal), seen(false, true, rect(-8, -8, 1936, 1056))).unwrap();
        assert_eq!(
            max,
            WindowState {
                maximized: true,
                ..normal.clone()
            }
        );
        for hidden in [
            seen(true, false, rect(10, 20, 900, 600)),
            seen(false, false, rect(-32000, -32000, 160, 28)),
            seen(false, false, rect(0, 0, 0, 0)),
        ] {
            assert_eq!(track(Some(&max), hidden), None);
        }
        assert_eq!(
            track(Some(&normal), seen(false, false, rect(10, 20, 900, 600))),
            None
        );
    }

    #[test]
    fn a_window_let_go_lies_under_the_pointer_and_on_its_monitor() {
        let min = (360.0, 240.0);
        let area = rect(0, 0, 1920, 1040);
        let at = |point, inner, scale, area| drop_at(point, inner, min, scale, area);
        let size = (900.0, 600.0);
        assert_eq!(at((500, 300), size, 1.0, area), rect(420, 285, 900, 600));
        // At the edges it stays inside, frame included.
        assert_eq!(at((5, 2), size, 1.0, area), rect(0, 0, 900, 600));
        assert_eq!(
            at((1915, 1035), size, 1.0, area),
            rect(1920 - 916, 1040 - 639, 900, 600)
        );
        // A scaled monitor left of the main one: logical sizes, physical places.
        let left = rect(-2560, 0, 2560, 1400);
        assert_eq!(
            at((-2000, 300), size, 1.5, left),
            rect(-2120, 277, 1350, 900)
        );
        // Never smaller than a window may be, never larger than the monitor takes.
        assert_eq!(at((500, 300), (100.0, 50.0), 1.0, area).width, 360);
        assert_eq!(at((500, 300), (100.0, 50.0), 1.0, area).height, 240);
        let small = rect(0, 0, 800, 600);
        assert_eq!(at((400, 300), size, 1.0, small), rect(0, 0, 784, 561));
    }
}
