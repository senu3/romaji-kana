use std::{error::Error, io};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager, WindowEvent,
};

const MAIN_WINDOW: &str = "main";

pub(crate) fn setup(app: &mut App) -> Result<(), Box<dyn Error>> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| io::Error::other("Main window is missing"))?;
    let icon = app
        .default_window_icon()
        .ok_or_else(|| io::Error::other("Application icon is missing"))?;
    let open = MenuItem::with_id(app, "tray-open", "開く", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "終了", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    TrayIconBuilder::new()
        .icon(icon.clone())
        .tooltip("Romaji Kana")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main_window(app),
            "tray-quit" => {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    let _ = window.close();
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    let main_window = window.clone();
    window.on_window_event(move |event| {
        // Windows reports minimization as a resize event.
        if matches!(event, WindowEvent::Resized(_))
            && main_window.is_minimized().unwrap_or(false)
            && main_window.is_visible().unwrap_or(false)
        {
            let _ = main_window.hide();
        }
    });
    Ok(())
}

pub(crate) fn request_show_main_window(app: &AppHandle) {
    // Let the Windows launch notification return before changing window focus.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || show_main_window(&handle));
    });
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
