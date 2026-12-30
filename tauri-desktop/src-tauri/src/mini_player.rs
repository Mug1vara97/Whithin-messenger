//! Always-on-top mini player window plus music controls in the tray menu. Both drive the
//! player webview through the same `music-remote` / `music-now` events as the titlebar player.

use std::sync::{Mutex, OnceLock};

use tauri::menu::MenuItem;
use tauri::{
    AppHandle, Emitter, EventTarget, Listener, LogicalSize, Manager, PhysicalPosition,
    WebviewWindow, WebviewWindowBuilder, Wry,
};

pub const LABEL: &str = "mini-player";
const COMPACT: LogicalSize<f64> = LogicalSize::new(300.0, 54.0);
const EXPANDED: LogicalSize<f64> = LogicalSize::new(570.0, 170.0);
const TOP_MARGIN: f64 = 8.0;
#[cfg(windows)]
const CORNER_RADIUS: f64 = 22.0;

pub struct TrayMusicItems {
    pub toggle_play: MenuItem<Wry>,
    pub now: MenuItem<Wry>,
}

static TRAY_ITEMS: OnceLock<TrayMusicItems> = OnceLock::new();
static LAST_TOOLTIP: Mutex<String> = Mutex::new(String::new());

/// Sends a playback command to the player webview (a no-op until the player has been opened).
pub fn remote(app: &AppHandle, action: &str) {
    let _ = app.emit_to(
        EventTarget::webview(crate::music_window::LABEL),
        "music-remote",
        serde_json::json!({ "action": action }),
    );
}

fn layout(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    if let Some((x, y, width, _)) = crate::desktop_shell::primary_work_area(window.app_handle()) {
        let monitor = window.primary_monitor()?;
        if let Some(monitor) = monitor {
            let scale = monitor.scale_factor().max(0.5);
            let position = PhysicalPosition::new(
                ((x + (width - size.width) / 2.0) * scale).round() as i32,
                ((y + TOP_MARGIN) * scale).round() as i32,
            );
            let physical = size.to_physical::<u32>(scale);
            #[cfg(windows)]
            {
                use windows::Win32::UI::WindowsAndMessaging::{
                    SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
                };
                let hwnd = window.hwnd()?;
                unsafe {
                    SetWindowPos(
                        hwnd,
                        None,
                        position.x,
                        position.y,
                        physical.width as i32,
                        physical.height as i32,
                        SWP_NOACTIVATE | SWP_NOZORDER,
                    )
                }
                .map_err(std::io::Error::other)?;
                return Ok(());
            }
            #[cfg(not(windows))]
            {
                window.set_position(position)?;
                return window.set_size(physical);
            }
        }
    }
    window.set_size(size)
}

#[cfg(windows)]
fn set_panel_region(window: &WebviewWindow, size: LogicalSize<f64>) -> tauri::Result<()> {
    use windows::Win32::Foundation::{POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        ClientToScreen, CreateRoundRectRgn, DeleteObject, SetWindowRgn,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;

    let scale = window.scale_factor()?;
    let client = window.inner_size()?;
    let panel = size.to_physical::<i32>(scale);
    let diameter = (CORNER_RADIUS * 2.0 * scale).round() as i32;
    let hwnd = window.hwnd()?;
    let mut bounds = RECT::default();
    let mut origin = POINT::default();
    unsafe { GetWindowRect(hwnd, &mut bounds) }.map_err(std::io::Error::other)?;
    if !unsafe { ClientToScreen(hwnd, &mut origin) }.as_bool() {
        return Err(std::io::Error::other("Could not locate the mini player client area").into());
    }

    let left = origin.x - bounds.left + (client.width as i32 - panel.width).max(0) / 2;
    let top = origin.y - bounds.top;
    // Clip just inside the CSS edge so pixels from the native surface cannot show at the corners.
    const INSET: i32 = 1;
    let region = unsafe {
        CreateRoundRectRgn(
            left + INSET,
            top + INSET,
            left + panel.width - INSET,
            top + panel.height - INSET,
            diameter,
            diameter,
        )
    };
    if region.is_invalid() {
        return Err(std::io::Error::other("Could not create the mini player window region").into());
    }

    // Keep the WebView surface the same size. The native region passes clicks outside the panel
    // through to the windows underneath, including the transparent margins in compact mode.
    if unsafe { SetWindowRgn(hwnd, Some(region), false) } == 0 {
        unsafe {
            let _ = DeleteObject(region.into());
        }
        return Err(std::io::Error::other("Could not update the mini player window region").into());
    }
    // Windows owns the region after a successful SetWindowRgn.
    Ok(())
}

#[cfg(windows)]
fn hide_native_frame(window: &WebviewWindow) -> tauri::Result<()> {
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    let hwnd = window.hwnd()?;
    if unsafe { GetWindowThreadProcessId(hwnd, None) == GetCurrentThreadId() } {
        return configure_native_frame(window);
    }

    // Win32 subclassing must run on the thread that owns the window.
    let (send, receive) = std::sync::mpsc::channel();
    let target = window.clone();
    window.run_on_main_thread(move || {
        let _ = send.send(configure_native_frame(&target));
    })?;
    receive
        .recv_timeout(std::time::Duration::from_secs(3))
        .map_err(std::io::Error::other)?
}

#[cfg(windows)]
fn configure_native_frame(window: &WebviewWindow) -> tauri::Result<()> {
    use std::{mem::size_of_val, ptr::from_ref};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMNCRP_DISABLED, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_NCRENDERING_POLICY, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_STYLE, STYLESTRUCT, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_ERASEBKGND, WM_NCACTIVATE,
        WM_NCDESTROY, WM_NCPAINT, WM_STYLECHANGING, WS_CAPTION, WS_POPUP, WS_SYSMENU,
        WS_THICKFRAME,
    };

    fn popup_style(style: u32) -> u32 {
        (style & !(WS_CAPTION | WS_SYSMENU | WS_THICKFRAME).0) | WS_POPUP.0
    }

    unsafe extern "system" fn overlay_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        mut lparam: LPARAM,
        subclass_id: usize,
        _: usize,
    ) -> LRESULT {
        match message {
            WM_STYLECHANGING if wparam.0 as i32 == GWL_STYLE.0 => {
                if let Some(styles) = (lparam.0 as *mut STYLESTRUCT).as_mut() {
                    // Tao reapplies WS_CAPTION on window state changes, even for undecorated windows.
                    styles.styleNew = popup_style(styles.styleNew);
                }
            }
            WM_NCPAINT => return LRESULT(0),
            WM_NCACTIVATE => lparam = LPARAM(-1),
            WM_ERASEBKGND => return LRESULT(1),
            WM_NCDESTROY => {
                let _ = RemoveWindowSubclass(hwnd, Some(overlay_proc), subclass_id);
            }
            _ => {}
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }

    let hwnd = window.hwnd()?;
    let policy = DWMNCRP_DISABLED;
    let corners = DWMWCP_DONOTROUND;
    let border = DWMWA_COLOR_NONE;
    if !unsafe { SetWindowSubclass(hwnd, Some(overlay_proc), 1, 0) }.as_bool() {
        return Err(std::io::Error::other("Could not configure the mini player overlay").into());
    }
    // The Windows 11 overrides may be unavailable on older Windows versions.
    unsafe {
        let style = GetWindowLongW(hwnd, GWL_STYLE);
        SetWindowLongW(hwnd, GWL_STYLE, popup_style(style as u32) as i32);
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_NCRENDERING_POLICY,
            from_ref(&policy).cast(),
            size_of_val(&policy) as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            from_ref(&corners).cast(),
            size_of_val(&corners) as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            from_ref(&border).cast(),
            size_of_val(&border) as u32,
        );
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
        .map_err(std::io::Error::other)?;
    }
    Ok(())
}

fn create(app: &AppHandle) -> Result<(), String> {
    let window_size = if cfg!(windows) { EXPANDED } else { COMPACT };
    let window = WebviewWindowBuilder::new(app, LABEL, crate::asset_url("mini-player.html")?)
        .title("Whithin — мини-плеер")
        .inner_size(window_size.width, window_size.height)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .shadow(false)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("Failed to open mini player: {e}"))?;
    let result = (|| {
        layout(&window, window_size)?;
        #[cfg(windows)]
        {
            hide_native_frame(&window)?;
            set_panel_region(&window, COMPACT)?;
        }
        window.show()
    })();
    if result.is_err() {
        let _ = window.destroy();
    }
    result.map_err(|e| e.to_string())
}

/// `visible: None` toggles. Returns the resulting visibility.
pub fn set_visible(app: &AppHandle, visible: Option<bool>) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        let target = visible.unwrap_or(!window.is_visible().unwrap_or(false));
        if target {
            window.show().map_err(|e| e.to_string())?;
            let _ = window.set_always_on_top(true);
        } else {
            window.hide().map_err(|e| e.to_string())?;
        }
        return Ok(target);
    }
    if visible == Some(false) {
        return Ok(false);
    }
    create(app)?;
    remote(app, "sync");
    Ok(true)
}

#[tauri::command]
pub fn mini_player_show(app: AppHandle, visible: Option<bool>) -> Result<bool, String> {
    set_visible(&app, visible)
}

#[tauri::command]
pub fn mini_player_set_expanded(window: WebviewWindow, expanded: bool) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Only the mini player can change its layout".into());
    }
    let size = if expanded { EXPANDED } else { COMPACT };
    #[cfg(windows)]
    let result = set_panel_region(&window, size);
    #[cfg(not(windows))]
    let result = layout(&window, size);
    result.map_err(|e| e.to_string())
}

/// Brings the main window back with the full player open.
#[tauri::command]
pub async fn mini_player_open_full(app: AppHandle) -> Result<(), String> {
    crate::desktop_parity::show_main_window(&app);
    crate::music_window::music_show(app, Some(true))
        .await
        .map(|_| ())
}

pub fn register_tray_items(items: TrayMusicItems) {
    let _ = TRAY_ITEMS.set(items);
}

/// Mirrors the current track into the tray tooltip and music menu items.
pub fn watch_now_playing(app: &AppHandle) {
    let handle = app.clone();
    app.listen_any("music-now", move |event| {
        let Ok(now) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
            return;
        };
        let playing = now["playing"].as_bool().unwrap_or(false);
        let track = now["track"].as_object();
        let label = track.map(|t| {
            format!(
                "{} — {}",
                t.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                t.get("artist").and_then(|v| v.as_str()).unwrap_or("")
            )
        });

        if let Some(items) = TRAY_ITEMS.get() {
            let _ = items.toggle_play.set_text(if playing {
                "Пауза"
            } else {
                "Слушать"
            });
            let _ = items.toggle_play.set_enabled(track.is_some());
            let mut now_text = label.clone().unwrap_or_else(|| "Ничего не играет".into());
            if now_text.chars().count() > 48 {
                now_text = now_text.chars().take(47).collect::<String>() + "…";
            }
            let _ = items.now.set_text(now_text);
        }

        let tooltip = match &label {
            Some(label) => format!("Whithin\n{} {label}", if playing { "▶" } else { "⏸" }),
            None => "Whithin".into(),
        };
        let Ok(mut last) = LAST_TOOLTIP.lock() else {
            return;
        };
        if *last == tooltip {
            return;
        }
        *last = tooltip.clone();
        if let Some(tray) = handle.tray_by_id(crate::desktop_shell::TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip.chars().take(127).collect::<String>()));
        }
    });
}
