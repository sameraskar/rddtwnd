//! Portrait mode geometry.
//!
//! Pure layout math for the narrow window docked to the right edge of the
//! work area. Everything here works in logical pixels, the same units as
//! `WindowState`. The windowing layer reads the monitor work area, calls these
//! functions and applies the result to the Tauri window.

use crate::config::{PORTRAIT_HEIGHT, PORTRAIT_WIDTH};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Desktop,
    Portrait,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Layout {
    pub mode: Mode,
    pub bounds: Rect,
}

fn fits(rect: Rect, work: Rect) -> bool {
    if rect.width == 0 || rect.height == 0 || work.width == 0 || work.height == 0 {
        return false;
    }
    let right = rect.x as i64 + rect.width as i64;
    let bottom = rect.y as i64 + rect.height as i64;
    let work_right = work.x as i64 + work.width as i64;
    let work_bottom = work.y as i64 + work.height as i64;
    rect.x >= work.x && rect.y >= work.y && right <= work_right && bottom <= work_bottom
}

/// Keeps a rectangle inside the work area. Size is capped to the work area,
/// position is moved inward just enough to show every edge.
pub fn clamp_rect(rect: Rect, work: Rect) -> Rect {
    if work.width == 0 || work.height == 0 {
        return rect;
    }
    let width = rect.width.clamp(1, work.width);
    let height = rect.height.clamp(1, work.height);
    let max_x = work.x + (work.width - width) as i32;
    let max_y = work.y + (work.height - height) as i32;
    let x = rect.x.clamp(work.x, max_x);
    let y = rect.y.clamp(work.y, max_y);
    Rect {
        x,
        y,
        width,
        height,
    }
}

/// The portrait rectangle: `PORTRAIT_WIDTH` by `PORTRAIT_HEIGHT`, docked to
/// the right edge of the work area and centred vertically, clamped when the
/// work area is smaller than the portrait size.
pub fn portrait_rect(work: Rect) -> Rect {
    let work_width = work.width.max(1);
    let work_height = work.height.max(1);
    let width = PORTRAIT_WIDTH.min(work_width);
    let height = PORTRAIT_HEIGHT.min(work_height);
    let x = work.x + (work_width - width) as i32;
    let y = work.y + ((work_height - height) as i32) / 2;
    clamp_rect(
        Rect {
            x,
            y,
            width,
            height,
        },
        Rect {
            x: work.x,
            y: work.y,
            width: work_width,
            height: work_height,
        },
    )
}

pub fn enter_portrait(work: Rect) -> Layout {
    Layout {
        mode: Mode::Portrait,
        bounds: portrait_rect(work),
    }
}

/// Restores the desktop rectangle. The saved size and position come back
/// exactly when they still fit the work area; otherwise the rectangle is
/// clamped so the window cannot end up off screen.
pub fn leave_portrait(saved_desktop: Option<Rect>, fallback: Rect, work: Rect) -> Layout {
    let desired = saved_desktop.unwrap_or(fallback);
    let bounds = if fits(desired, work) {
        desired
    } else {
        clamp_rect(desired, work)
    };
    Layout {
        mode: Mode::Desktop,
        bounds,
    }
}

/// One toggle from either mode. Used by tests to prove the round trip.
#[cfg(test)]
pub fn toggle(mode: Mode, desktop: Rect, work: Rect) -> Layout {
    match mode {
        Mode::Desktop => enter_portrait(work),
        Mode::Portrait => leave_portrait(Some(desktop), desktop, work),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work(x: i32, y: i32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn portrait_docks_to_the_right_edge_of_the_work_area() {
        let layout = enter_portrait(work(0, 0, 1920, 1040));
        assert_eq!(layout.mode, Mode::Portrait);
        assert_eq!(
            layout.bounds,
            Rect {
                x: 1460,
                y: 60,
                width: 460,
                height: 920,
            }
        );
    }

    #[test]
    fn portrait_clamps_to_a_smaller_work_area() {
        let small = enter_portrait(work(0, 0, 400, 700));
        assert_eq!(
            small.bounds,
            Rect {
                x: 0,
                y: 0,
                width: 400,
                height: 700,
            }
        );
        let tiny = enter_portrait(work(10, 20, 300, 300));
        assert_eq!(
            tiny.bounds,
            Rect {
                x: 10,
                y: 20,
                width: 300,
                height: 300,
            }
        );
    }

    #[test]
    fn portrait_uses_the_work_area_offset_not_the_screen_origin() {
        let layout = enter_portrait(work(0, 40, 1920, 1000));
        assert_eq!(layout.bounds.x, 1460);
        assert_eq!(layout.bounds.y, 40 + 40);
        assert!(layout.bounds.y + layout.bounds.height as i32 <= 1040);
    }

    #[test]
    fn portrait_docks_on_a_secondary_monitor_to_the_left() {
        let layout = enter_portrait(work(-1920, 0, 1920, 1040));
        assert_eq!(
            layout.bounds,
            Rect {
                x: -460,
                y: 60,
                width: 460,
                height: 920,
            }
        );
    }

    #[test]
    fn portrait_docks_on_a_secondary_monitor_to_the_right() {
        let layout = enter_portrait(work(1920, 100, 2560, 1400));
        assert_eq!(layout.bounds.x, 1920 + 2560 - 460);
        assert_eq!(layout.bounds.y, 100 + (1400 - 920) / 2);
        assert_eq!(layout.bounds.width, 460);
        assert_eq!(layout.bounds.height, 920);
    }

    #[test]
    fn leaving_portrait_restores_the_desktop_rect_exactly() {
        let desktop = Rect {
            x: 100,
            y: 80,
            width: 1500,
            height: 950,
        };
        let layout = leave_portrait(Some(desktop), desktop, work(0, 0, 1920, 1040));
        assert_eq!(layout.mode, Mode::Desktop);
        assert_eq!(layout.bounds, desktop);
    }

    #[test]
    fn leaving_portrait_clamps_an_offscreen_desktop_rect() {
        let desktop = Rect {
            x: 1900,
            y: 1200,
            width: 1200,
            height: 800,
        };
        let layout = leave_portrait(Some(desktop), desktop, work(0, 0, 1920, 1040));
        assert_eq!(
            layout.bounds,
            Rect {
                x: 720,
                y: 240,
                width: 1200,
                height: 800,
            }
        );
    }

    #[test]
    fn leaving_portrait_shrinks_a_desktop_rect_larger_than_the_work_area() {
        let desktop = Rect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1400,
        };
        let layout = leave_portrait(Some(desktop), desktop, work(0, 0, 1920, 1040));
        assert_eq!(
            layout.bounds,
            Rect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1040,
            }
        );
    }

    #[test]
    fn leaving_without_a_saved_rect_uses_the_fallback() {
        let fallback = Rect {
            x: 30,
            y: 40,
            width: 1400,
            height: 900,
        };
        let layout = leave_portrait(None, fallback, work(0, 0, 1920, 1040));
        assert_eq!(layout.bounds, fallback);
        let clamped = leave_portrait(None, fallback, work(0, 0, 800, 600));
        assert_eq!(
            clamped.bounds,
            Rect {
                x: 0,
                y: 0,
                width: 800,
                height: 600,
            }
        );
    }

    #[test]
    fn toggle_round_trips_and_always_stays_on_screen() {
        let areas = [
            work(0, 0, 1920, 1040),
            work(0, 0, 1366, 728),
            work(-1920, 0, 1920, 1040),
            work(1920, 0, 2560, 1400),
            work(0, 40, 1280, 680),
        ];
        for area in areas {
            let desktop = Rect {
                x: area.x + (area.width / 10) as i32,
                y: area.y + (area.height / 10) as i32,
                width: (area.width * 3) / 4,
                height: (area.height * 3) / 4,
            };
            let portrait = toggle(Mode::Desktop, desktop, area);
            assert_eq!(portrait.mode, Mode::Portrait);
            assert!(fits(portrait.bounds, area), "portrait fits {area:?}");
            assert!(portrait.bounds.width <= PORTRAIT_WIDTH);
            assert!(portrait.bounds.height <= PORTRAIT_HEIGHT);
            let right = portrait.bounds.x + portrait.bounds.width as i32;
            assert_eq!(right, area.x + area.width as i32, "docked right");
            let back = toggle(Mode::Portrait, desktop, area);
            assert_eq!(back.mode, Mode::Desktop);
            assert_eq!(back.bounds, desktop);
        }
    }

    #[test]
    fn clamp_rect_handles_negative_coordinates() {
        let rect = Rect {
            x: -3000,
            y: -2000,
            width: 500,
            height: 500,
        };
        assert_eq!(
            clamp_rect(rect, work(-1920, 0, 1920, 1040)),
            Rect {
                x: -1920,
                y: 0,
                width: 500,
                height: 500,
            }
        );
    }
}
