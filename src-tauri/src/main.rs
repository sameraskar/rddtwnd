#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_identity;
mod config;
mod dialogs;
mod downloads;
mod hotkeys;
mod logging;
mod navigation;
mod notify;
mod permissions;
mod portrait;
mod recent;
mod report;
mod screenshot;
mod settings;
mod skin;
mod state;
mod tray;
mod updater;
mod webview_hooks;
mod webview_windows;
mod windowing;
mod zoom;

fn main() {
    // First lines of the process: the log and the panic hook exist before any plugin or setup code runs.
    logging::init_early();
    let built = tauri::Builder::default()
        // The single instance plugin has to be first so a second launch reaches it.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            log::info!("second launch detected, summoning the window");
            windowing::summon(app);
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![state::AUTOSTART_ARG]),
        ))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    hotkeys::on_shortcut(app, shortcut, event);
                })
                .build(),
        )
        .setup(|app| {
            log::info!("setup entered");
            app_identity::install(app.handle());
            log::info!("setup: identity done");
            windowing::setup(app.handle())?;
            updater::start(app.handle().clone());
            log::info!("setup: finished");
            Ok(())
        })
        .on_window_event(|window, event| {
            windowing::on_window_event(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            settings::get_settings,
            settings::update_settings,
            settings::save_support_log,
        ])
        .build(tauri::generate_context!());

    match built {
        Ok(app) => {
            log::info!("app built, entering the run loop");
            app.run(|app, event| {
                windowing::on_run_event(app, &event);
            });
        }
        Err(error) => {
            log::error!("the app could not be built: {error}");
            dialogs::tell(
                "RddtWnd could not start",
                &format!("RddtWnd stopped while starting: {error}"),
            );
            std::process::exit(1);
        }
    }
}
