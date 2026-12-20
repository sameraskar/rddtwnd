use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

use crate::config::{self, Config};
use crate::portrait::{self, Rect};
use crate::state::{Action, AppCore, Event, Paths, Phase, AUTOSTART_ARG, START_URL, WINDOW_LABEL};
use crate::{
    hotkeys, logging, navigation, notify, permissions, screenshot, tray, webview_hooks, zoom,
};

/// Wry's own default string. Any argument string replaces it, so it is repeated
/// here whenever a switch of our own is needed.
const WRYS_DEFAULT_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // The log already runs (`logging::init_early` in main). `init` here is a
    // no-op unless that early start failed to find a folder.
    let local = match app.path().app_local_data_dir() {
        Ok(path) => path,
        Err(error) => {
            let fallback = std::env::temp_dir().join(logging::IDENTIFIER);
            log::error!(
                "could not resolve the local data folder: {error}; using {}",
                fallback.display()
            );
            fallback
        }
    };
    if let Err(error) = std::fs::create_dir_all(&local) {
        log::error!("could not create {}: {error}", local.display());
    }
    logging::init(&local.join("logs"));
    log::info!("RddtWnd {} starting", env!("CARGO_PKG_VERSION"));
    log::info!("setup: data folder ready at {}", local.display());

    let config_file = local.join("config.json");
    let config = config::load(&config_file);
    log::info!("setup: config loaded from {}", config_file.display());
    if !config_file.exists() {
        if let Err(error) = config::save(&config_file, &config) {
            log::warn!("could not write the default config: {error}");
        }
    }

    let gpu_profile = local.join("webview2-gpu-off");
    if !config.gpu_acceleration {
        log::info!(
            "gpu acceleration off, separate profile at {}",
            gpu_profile.display()
        );
        if needs_gpu_sign_in_notice(config.gpu_acceleration, gpu_profile.exists()) {
            notify::toast(
                app,
                "RddtWnd: GPU acceleration is off",
                "This mode keeps its own profile, so sign in to reddit.com once here.",
            );
        }
    }

    let downloads_dir = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| local.join("Downloads"));
    if let Err(error) = std::fs::create_dir_all(&downloads_dir) {
        log::warn!("could not create the downloads folder: {error}");
    }

    let started_by_windows = std::env::args().any(|argument| argument == AUTOSTART_ARG);

    let core = AppCore {
        paths: Paths {
            profile_gpu_on: local.join("webview2"),
            profile_gpu_off: local.join("webview2-gpu-off"),
            config_file,
        },
        downloads_dir,
        config: Mutex::new(config.clone()),
        phase: Mutex::new(if started_by_windows {
            Phase::Destroyed
        } else {
            Phase::Visible
        }),
        hidden_since: Mutex::new(None),
        destroy_allowed: std::sync::atomic::AtomicBool::new(false),
    };
    app.manage(core);

    sync_autostart(app, &config);

    let registered = hotkeys::register(app);
    app.manage(registered);
    log::info!("setup: hotkeys registered");
    // A tray failure must not stop the app. Without a tray the window still opens.
    match tray::build(app) {
        Ok(()) => log::info!("setup: tray built"),
        Err(error) => log::error!("setup: the tray could not be built: {error}"),
    }

    if started_by_windows {
        log::info!("started by Windows, staying in the tray until summoned");
    } else if let Err(error) = create_window(app) {
        log::error!("could not create the window: {error}");
    } else {
        log::info!("setup: window created");
    }

    start_threshold_watch(app.clone());
    Ok(())
}

/// The GPU-off mode keeps its own WebView2 profile, so the first start in that
/// mode begins signed out. That is worth one toast, once.
pub fn needs_gpu_sign_in_notice(gpu_acceleration: bool, profile_exists: bool) -> bool {
    !gpu_acceleration && !profile_exists
}

fn sync_autostart(app: &AppHandle, config: &Config) {
    use tauri_plugin_autostart::ManagerExt;
    match app.autolaunch().is_enabled() {
        Ok(enabled) if enabled == config.start_with_windows => {}
        Ok(enabled) => {
            let result = if config.start_with_windows {
                app.autolaunch().enable()
            } else {
                app.autolaunch().disable()
            };
            match result {
                Ok(()) => log::info!("start with windows aligned to the config: {enabled}"),
                Err(error) => log::warn!("could not align start with windows: {error}"),
            }
        }
        Err(error) => log::warn!("could not read the autostart state: {error}"),
    }
}

pub fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let created_at = std::time::Instant::now();
    if app.get_webview_window(WINDOW_LABEL).is_some() {
        log::warn!("a window already exists, not creating a second one");
        return Ok(());
    }
    let core = app.state::<AppCore>();
    core.destroy_allowed.store(false, Ordering::SeqCst);
    let (config, data_directory, downloads_dir) = {
        let config = core.config_snapshot();
        let data_directory = if config.gpu_acceleration {
            core.paths.profile_gpu_on.clone()
        } else {
            core.paths.profile_gpu_off.clone()
        };
        (config, data_directory, core.downloads_dir.clone())
    };

    // No reachability probe before the window. A DNS lookup plus a TCP connect
    // ran on this thread and pushed the first paint back by seconds on a slow
    // network. The window is built straight away on the real URL and a failed
    // first load is swapped for the offline page by the navigation handler.
    let url = WebviewUrl::External(START_URL.parse().expect("the start url is valid"));

    let portrait_rect = if config.portrait.active {
        Some(portrait::portrait_rect(primary_work_area(app)))
    } else {
        None
    };
    let (initial_width, initial_height, min_width, min_height) = match portrait_rect {
        Some(rect) => (
            rect.width as f64,
            rect.height as f64,
            config::MIN_PORTRAIT_WIDTH as f64,
            config::MIN_PORTRAIT_HEIGHT as f64,
        ),
        None => (
            config.window.width as f64,
            config.window.height as f64,
            config::MIN_WINDOW_WIDTH as f64,
            config::MIN_WINDOW_HEIGHT as f64,
        ),
    };

    let mut builder = WebviewWindowBuilder::new(app, WINDOW_LABEL, url)
        .title("RddtWnd")
        .inner_size(initial_width, initial_height)
        .min_inner_size(min_width, min_height)
        .visible(false)
        .data_directory(data_directory)
        // Tauri's own drag and drop handler has to be off for HTML5 file drops.
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            if navigation::is_permitted(url) {
                return true;
            }
            // A blocked navigation is only a log line. Opening the target in the
            // default browser here let redirected navigations, subframes and ads
            // launch the browser without a click; real clicks reach the browser
            // through the click forwarder instead.
            log::info!("blocked navigation to {}", navigation::origin_label(url));
            false
        });

    if !config.gpu_acceleration {
        // Different browser arguments mean a different profile directory, which
        // is why the GPU off switch uses its own folder.
        builder =
            builder.additional_browser_args(&format!("--disable-gpu {WRYS_DEFAULT_BROWSER_ARGS}"));
    }

    if let Some(rect) = portrait_rect {
        builder = builder.position(rect.x as f64, rect.y as f64);
        if config.portrait.always_on_top {
            builder = builder.always_on_top(true);
        }
    } else {
        if let (Some(x), Some(y)) = (config.window.x, config.window.y) {
            if position_is_on_screen(x, y, app) {
                builder = builder.position(x as f64, y as f64);
            } else {
                log::info!("the saved window position is off screen, centering instead");
            }
        }
        if config.window.maximized {
            builder = builder.maximized(true);
        }
    }

    let window = builder.build()?;
    log::info!("window built in {} ms", created_at.elapsed().as_millis());
    permissions::install(&window);
    webview_hooks::install(&window, app, &downloads_dir);
    // Before the first paint: a window rebuilt after a destroy comes back at the
    // zoom the user last chose, not at 100 percent.
    zoom::install_keys(&window, app);
    zoom::apply(app, config.zoom_factor, "window created");
    window.show()?;
    window.set_focus()?;
    log::info!(
        "window created and shown in {} ms",
        created_at.elapsed().as_millis()
    );
    Ok(())
}

/// Converts a monitor work area from physical to logical pixels. The pure
/// layout code in `portrait.rs` works in logical pixels, like `WindowState`.
fn logical_work_area(monitor: Option<tauri::window::Monitor>) -> Rect {
    let Some(monitor) = monitor else {
        return Rect {
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
        };
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let position = area.position;
    let size = area.size;
    Rect {
        x: (f64::from(position.x) / scale).round() as i32,
        y: (f64::from(position.y) / scale).round() as i32,
        width: (f64::from(size.width) / scale).round().max(1.0) as u32,
        height: (f64::from(size.height) / scale).round().max(1.0) as u32,
    }
}

fn primary_work_area(app: &AppHandle) -> Rect {
    logical_work_area(app.primary_monitor().ok().flatten())
}

/// Runs a named UI action requested by the injected skin. Only the actions
/// listed in `navigation::action_from_url` reach here.
pub fn run_page_action(app: &AppHandle, action: &str) {
    match action {
        "portrait" => toggle_portrait(app),
        "recent-first" => toggle_recent_first(app),
        "settings" => {
            if let Err(error) = crate::settings::open(app) {
                log::warn!("could not open the settings window: {error}");
            }
        }
        other => log::warn!("ignored unknown page action {other}"),
    }
}

/// Flips Recent first. Turning it off reloads the unsorted URL when the
/// current feed was mapped to New, so the change is visible at once.
pub fn toggle_recent_first(app: &AppHandle) {
    let was_on = app.state::<AppCore>().config_snapshot().skin.recent_first;
    change_config(app, |config| {
        config.skin.recent_first = !was_on;
    });
    if was_on {
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            if let Ok(url) = window.url() {
                let mut target = url.clone();
                let mut changed = false;
                let path = url.path().trim_end_matches('/').to_string();
                if let Some(base) = path.strip_suffix("/new") {
                    target.set_path(if base.is_empty() { "/" } else { base });
                    changed = true;
                }
                let sort_new = url
                    .query_pairs()
                    .any(|(key, value)| key.eq_ignore_ascii_case("sort") && value == "new");
                if sort_new {
                    let pairs: Vec<(String, String)> = url
                        .query_pairs()
                        .filter(|(key, _)| !key.eq_ignore_ascii_case("sort"))
                        .map(|(key, value)| (key.into_owned(), value.into_owned()))
                        .collect();
                    target.set_query(None);
                    {
                        let mut query = target.query_pairs_mut();
                        for (key, value) in pairs {
                            query.append_pair(&key, &value);
                        }
                    }
                    changed = true;
                }
                if changed {
                    let _ = window.navigate(target);
                }
            }
        }
    }
    tray::sync_recent_check(app, !was_on);
}

/// Switches the card view type from the tray or a menu, saving it and pushing
/// it to the live page. The view menu checkmarks follow.
pub fn set_skin_view(app: &AppHandle, view: crate::config::ViewType) {
    change_config(app, |config| config.skin.view = view);
    tray::sync_view_checks(app, view);
}

pub fn toggle_portrait(app: &AppHandle) {
    let active = app.state::<AppCore>().config_snapshot().portrait.active;
    set_portrait(app, !active);
}

/// Enters or leaves portrait mode on the live window. The same URL and scroll
/// position stay loaded: the shell only resizes the window, moves it to the
/// right edge of the work area (or back) and pushes the portrait flag to the
/// skin. Desktop geometry is kept in `config.window` while portrait is active.
pub fn set_portrait(app: &AppHandle, enable: bool) {
    let current = app.state::<AppCore>().config_snapshot();
    if current.portrait.active == enable {
        return;
    }
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        change_config(app, |config| config.portrait.active = enable);
        tray::sync_portrait_check(app, enable);
        return;
    };
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let work = logical_work_area(monitor);

    if enable {
        let scale = window.scale_factor().unwrap_or(1.0);
        let maximized = window.is_maximized().ok();
        let size = window.inner_size().ok().map(|size| {
            let size = size.to_logical::<f64>(scale);
            (
                size.width.round().max(config::MIN_WINDOW_WIDTH as f64) as u32,
                size.height.round().max(config::MIN_WINDOW_HEIGHT as f64) as u32,
            )
        });
        let position = window.outer_position().ok().map(|position| {
            let position = position.to_logical::<f64>(scale);
            (position.x.round() as i32, position.y.round() as i32)
        });
        change_config(app, |config| {
            if let Some(maximized) = maximized {
                config.window.maximized = maximized;
            }
            if !config.window.maximized {
                if let Some((width, height)) = size {
                    config.window.width = width;
                    config.window.height = height;
                }
                if let Some((x, y)) = position {
                    config.window.x = Some(x);
                    config.window.y = Some(y);
                }
            }
            config.portrait.active = true;
        });
        let rect = portrait::enter_portrait(work).bounds;
        let _ = window.unmaximize();
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            f64::from(config::MIN_PORTRAIT_WIDTH),
            f64::from(config::MIN_PORTRAIT_HEIGHT),
        ))));
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            f64::from(rect.width),
            f64::from(rect.height),
        )));
        let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(
            f64::from(rect.x),
            f64::from(rect.y),
        )));
        let _ = window.set_always_on_top(current.portrait.always_on_top);
        log::info!(
            "portrait mode on at {},{} {}x{}",
            rect.x,
            rect.y,
            rect.width,
            rect.height
        );
    } else {
        let desktop = current.window.clone();
        let width = desktop.width.max(config::MIN_WINDOW_WIDTH);
        let height = desktop.height.max(config::MIN_WINDOW_HEIGHT);
        let centered = Rect {
            x: work.x + ((work.width.saturating_sub(width)) as i32) / 2,
            y: work.y + ((work.height.saturating_sub(height)) as i32) / 2,
            width,
            height,
        };
        let saved = Rect {
            x: desktop.x.unwrap_or(centered.x),
            y: desktop.y.unwrap_or(centered.y),
            width,
            height,
        };
        let rect = portrait::leave_portrait(Some(saved), centered, work).bounds;
        let _ = window.set_always_on_top(false);
        let _ = window.set_min_size(Some(tauri::Size::Logical(tauri::LogicalSize::new(
            f64::from(config::MIN_WINDOW_WIDTH),
            f64::from(config::MIN_WINDOW_HEIGHT),
        ))));
        let _ = window.unmaximize();
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            f64::from(rect.width),
            f64::from(rect.height),
        )));
        let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(
            f64::from(rect.x),
            f64::from(rect.y),
        )));
        if desktop.maximized {
            let _ = window.maximize();
        }
        change_config(app, |config| config.portrait.active = false);
        log::info!(
            "portrait mode off at {},{} {}x{}",
            rect.x,
            rect.y,
            rect.width,
            rect.height
        );
    }
    tray::sync_portrait_check(app, enable);
    crate::skin::push(app);
}

fn position_is_on_screen(x: i32, y: i32, app: &AppHandle) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return false;
    };
    let screens: Vec<(i32, i32, u32, u32)> = monitors
        .iter()
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            (position.x, position.y, size.width, size.height)
        })
        .collect();
    bounds_are_on_screen(x, y, &screens)
}

/// The title bar corner plus a slice of the window must land on a real screen.
pub fn bounds_are_on_screen(x: i32, y: i32, screens: &[(i32, i32, u32, u32)]) -> bool {
    const REACH: i32 = 120;
    screens.iter().any(|(left, top, width, height)| {
        x + REACH >= *left
            && x <= *left + *width as i32 - 40
            && y >= *top - 10
            && y + 40 <= *top + *height as i32
    })
}

pub fn summon(app: &AppHandle) {
    let actions = app.state::<AppCore>().dispatch(Event::Summon);
    for action in actions {
        apply(app, action);
    }
}

pub fn toggle(app: &AppHandle) {
    let phase = app.state::<AppCore>().phase_now();
    if phase == Phase::Visible {
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            let visible = window.is_visible().unwrap_or(false);
            let focused = window.is_focused().unwrap_or(false);
            let minimized = window.is_minimized().unwrap_or(false);
            if visible && focused && !minimized {
                hide_to_tray(app);
                return;
            }
        }
    }
    summon(app);
}

pub fn hide_to_tray(app: &AppHandle) {
    save_window_state(app);
    let actions = app.state::<AppCore>().dispatch(Event::Hide);
    for action in actions {
        apply(app, action);
    }
}

fn apply(app: &AppHandle, action: Action) {
    let window = app.get_webview_window(WINDOW_LABEL);
    match action {
        Action::Show => {
            if let Some(window) = &window {
                let _ = window.show();
            }
        }
        Action::Focus => {
            if let Some(window) = &window {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
        Action::Resume => {
            if let Some(window) = &window {
                crate::webview_windows::resume(window);
            }
        }
        Action::Suspend => {
            if let Some(window) = &window {
                crate::webview_windows::suspend(window);
            }
        }
        Action::HideWindow => {
            if let Some(window) = &window {
                let _ = window.hide();
            }
        }
        Action::Destroy => destroy_window(app),
        Action::Recreate => recreate_window(app),
    }
}

fn destroy_window(app: &AppHandle) {
    let core = app.state::<AppCore>();
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        // Nothing to close, so the phase can move straight on.
        core.set_phase(Phase::Destroyed);
        return;
    };
    // A suspended controller cannot be resumed once it is gone, and TrySuspend
    // has already been asked for by the Hide transition. Hiding here covers the
    // path where the process was started hidden.
    let _ = window.hide();
    core.destroy_allowed.store(true, Ordering::SeqCst);
    log::info!("destroying the window after the hidden threshold");
    if let Err(error) = window.close() {
        // The window is alive and visible enough to be closed later, so the
        // phase must not claim it is gone.
        log::warn!("could not close the window: {error}");
        core.destroy_allowed.store(false, Ordering::SeqCst);
        core.set_phase(Phase::HiddenSuspended);
    }
}

/// Tray: Destroy now. The same path as the hidden threshold, on demand.
pub fn destroy_now(app: &AppHandle) {
    save_window_state(app);
    let core = app.state::<AppCore>();
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        crate::webview_windows::suspend(&window);
    }
    core.set_phase(Phase::Destroying);
    destroy_window(app);
}

/// Creating a window inside a synchronous handler is a deadlock risk on
/// Windows, so recreation is queued to the main thread from a separate thread.
/// `create_window` checks for an existing window, so a summon that arrives
/// while the destroy is still in flight shows the live window instead of
/// building a second one.
fn recreate_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        // A destroy may already be in flight for this window. Showing it without
        // clearing the flag would let that close land while the user is looking
        // at it.
        app.state::<AppCore>()
            .destroy_allowed
            .store(false, Ordering::SeqCst);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        crate::webview_windows::resume(&window);
        return;
    }
    let handle = app.clone();
    thread::spawn(move || {
        let creator = handle.clone();
        let queued = handle.run_on_main_thread(move || {
            if let Err(error) = create_window(&creator) {
                log::error!("could not recreate the window: {error}");
            }
        });
        if let Err(error) = queued {
            log::error!("could not queue the window recreation: {error}");
        }
    });
}

pub fn screenshot_to_clipboard(app: &AppHandle) {
    match screenshot::capture_primary_to_clipboard() {
        Ok(()) => {
            log::info!("screenshot copied to the clipboard");
            notify::toast(
                app,
                "Screenshot copied",
                "The screen is on the clipboard. Press Ctrl+V to paste it.",
            );
        }
        Err(error) => {
            log::warn!("screenshot failed: {error}");
            notify::toast(app, "Screenshot failed", &error);
        }
    }
    summon(app);
}

pub fn quit(app: &AppHandle) {
    save_window_state(app);
    log::info!("quitting");
    app.exit(0);
}

/// Changes and writes the config as one locked step.
pub fn change_config(app: &AppHandle, change: impl FnOnce(&mut Config)) {
    let core = app.state::<AppCore>();
    let previous = core.config_snapshot();
    let (_, saved) = core.update_config(change);
    if let Err(error) = saved {
        log::warn!("could not save the config: {error}");
    }
    let current = core.config_snapshot();
    if current.skin != previous.skin {
        crate::skin::push(app);
    }
    if current.skin.recent_first != previous.skin.recent_first {
        tray::sync_recent_check(app, current.skin.recent_first);
    }
    if current.portrait.active && current.portrait.always_on_top != previous.portrait.always_on_top
    {
        if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
            let _ = window.set_always_on_top(current.portrait.always_on_top);
        }
    }
}

pub fn save_window_state(app: &AppHandle) {
    // While portrait is active the window carries portrait geometry; the
    // desktop rectangle stored in `config.window` must stay untouched so the
    // way back restores it exactly.
    if app.state::<AppCore>().config_snapshot().portrait.active {
        return;
    }
    let Some(window) = app.get_webview_window(WINDOW_LABEL) else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let maximized = window.is_maximized().ok();
    let size = window.inner_size().ok().map(|size| {
        let size = size.to_logical::<f64>(scale);
        (size.width, size.height)
    });
    let position = window.outer_position().ok().map(|position| {
        let position = position.to_logical::<f64>(scale);
        (position.x.round() as i32, position.y.round() as i32)
    });

    change_config(app, |config| {
        if let Some(maximized) = maximized {
            config.window.maximized = maximized;
        }
        if !config.window.maximized {
            if let Some((width, height)) = size {
                config.window.width = width.round().max(config::MIN_WINDOW_WIDTH as f64) as u32;
                config.window.height = height.round().max(config::MIN_WINDOW_HEIGHT as f64) as u32;
            }
            if let Some((x, y)) = position {
                config.window.x = Some(x);
                config.window.y = Some(y);
            }
        }
    });
}

/// Which window an event belongs to. Only the main window drives the phase
/// machine and the tray; the settings window is logged and left alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowRole {
    Main,
    Settings,
    Other,
}

pub fn window_role(label: &str) -> WindowRole {
    if label == WINDOW_LABEL {
        WindowRole::Main
    } else if label == crate::settings::SETTINGS_LABEL {
        WindowRole::Settings
    } else {
        WindowRole::Other
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    match window_role(window.label()) {
        WindowRole::Main => {}
        WindowRole::Settings => {
            crate::settings::on_window_event(event);
            return;
        }
        WindowRole::Other => return,
    }
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let core = app.state::<AppCore>();
            if core.destroy_allowed.swap(false, Ordering::SeqCst) {
                save_window_state(app);
                *core.phase.lock().expect("phase lock") = Phase::Destroyed;
                log::info!("window destroyed");
                return;
            }
            api.prevent_close();
            first_hide_notice(app);
            hide_to_tray(app);
        }
        WindowEvent::Resized(_) if window.is_minimized().unwrap_or(false) => {
            let core = app.state::<AppCore>();
            if core.phase_now() == Phase::Visible {
                log::info!("window minimized, suspending the webview");
                let actions = core.dispatch(Event::Hide);
                for action in actions {
                    apply(app, action);
                }
            }
        }
        _ => {}
    }
}

fn first_hide_notice(app: &AppHandle) {
    let core = app.state::<AppCore>();
    if core.config_snapshot().first_hide_notice_shown {
        return;
    }
    notify::toast(
        app,
        "RddtWnd is still running",
        "RddtWnd is in the notification area. Right click the tray icon and choose Quit RddtWnd to close it.",
    );
}

pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    if let RunEvent::ExitRequested { api, code, .. } = event {
        save_window_state(app);
        if code.is_none() {
            api.prevent_exit();
        }
    }
}

fn start_threshold_watch(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(15));
        {
            let core = app.state::<AppCore>();
            if core.phase_now() == Phase::Visible {
                crate::skin::drain_read_ids(&app);
                crate::skin::drain_subreddit_prefs(&app);
                crate::skin::drain_diagnostics(&app);
            }
            let config = core.config_snapshot();
            if config.keep_ready || core.phase_now() != Phase::HiddenSuspended {
                continue;
            }
            let since = *core.hidden_since.lock().expect("hidden lock");
            let Some(since) = since else {
                continue;
            };
            let threshold = Duration::from_secs(u64::from(config.hidden_threshold_minutes) * 60);
            if since.elapsed() < threshold {
                continue;
            }
            log::info!(
                "hidden for {} minutes, destroying the webview",
                config.hidden_threshold_minutes
            );
            let actions = core.dispatch(Event::Threshold);
            for action in actions {
                apply(&app, action);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_window_never_counts_as_the_main_window() {
        assert_eq!(window_role(WINDOW_LABEL), WindowRole::Main);
        assert_eq!(window_role("settings"), WindowRole::Settings);
        assert_eq!(window_role("anything else"), WindowRole::Other);
        assert_ne!(window_role("settings"), WindowRole::Main);
    }

    #[test]
    fn only_the_main_window_reaches_the_phase_machine() {
        // on_window_event returns for Settings and Other before it reads
        // AppCore, so a settings close cannot move the phase or hide the tray.
        let source = include_str!("windowing.rs");
        let start = source.find("pub fn on_window_event").unwrap();
        let body = &source[start..];
        let guard = body.find("WindowRole::Settings =>").unwrap();
        let phase = body.find("core.phase").unwrap();
        assert!(
            guard < phase,
            "the settings arm must come before any phase use"
        );
    }
    #[test]
    fn saved_positions_stay_inside_a_screen() {
        let screens = [(0, 0, 1680, 1050)];
        assert!(bounds_are_on_screen(100, 100, &screens));
        assert!(bounds_are_on_screen(-100, 0, &screens));
        assert!(!bounds_are_on_screen(-5000, 100, &screens));
        assert!(!bounds_are_on_screen(100, 2000, &screens));
    }

    #[test]
    fn a_second_screen_counts_too() {
        let screens = [(0, 0, 1680, 1050), (1680, 0, 1920, 1080)];
        assert!(bounds_are_on_screen(2000, 100, &screens));
    }

    #[test]
    fn the_gpu_sign_in_notice_fires_only_on_the_first_gpu_off_start() {
        assert!(needs_gpu_sign_in_notice(false, false));
        assert!(!needs_gpu_sign_in_notice(false, true));
        assert!(!needs_gpu_sign_in_notice(true, false));
        assert!(!needs_gpu_sign_in_notice(true, true));
    }
}
