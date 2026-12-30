use std::time::Duration;

use tauri::{
    AppHandle, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use url::Url;

const LABEL: &str = "media-viewer";
const PATH: &str = "/media-viewer.html";
static VIEWER_CREATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn viewer_url(parent: &Webview) -> Result<Url, String> {
    let mut target = Url::parse(&super::client_url()).map_err(|error| error.to_string())?;
    let current = parent.url().map_err(|error| error.to_string())?;
    if current.origin() != target.origin() || !matches!(target.scheme(), "http" | "https") {
        return Err("The viewer must be opened from Whithin".into());
    }
    target.set_path(PATH);
    target.set_query(None);
    target.set_fragment(None);
    Ok(target)
}

fn create_viewer(parent: &Webview, target: Url) -> tauri::Result<WebviewWindow> {
    let origin = target.origin();
    let builder =
        WebviewWindowBuilder::new(parent.app_handle(), LABEL, WebviewUrl::External(target))
            .title("Whithin — Просмотр медиа")
            .visible(false)
            .focused(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .skip_taskbar(true)
            .background_color(tauri::window::Color(0, 0, 0, 0))
            .on_navigation(move |url| url.origin() == origin && url.path() == PATH);
    // The main window can host the messenger and the music player at the same time.
    #[cfg(windows)]
    let builder = builder.owner_raw(parent.window().hwnd()?);
    #[cfg(not(windows))]
    let builder = match parent.app_handle().get_webview_window(parent.label()) {
        Some(window) => builder.parent(&window)?,
        None => builder,
    };
    let viewer = builder.build()?;

    let window = viewer.clone();
    viewer.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            if window.hide().is_ok() {
                api.prevent_close();
                #[cfg(not(windows))]
                let _ = window.set_fullscreen(false);
                let _ = window.set_always_on_top(false);
                // Clear the selection in place so the webview and its assets stay loaded.
                let _ = window.eval(
                    "history.replaceState(null, '', location.pathname); dispatchEvent(new Event('hashchange'));",
                );
            }
        }
        WindowEvent::Focused(focused) => {
            let _ = window.set_always_on_top(*focused);
        }
        _ => {}
    });
    Ok(viewer)
}

pub fn warm_up(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let _creation = VIEWER_CREATION.lock().await;
        if app.get_webview_window(LABEL).is_some() {
            return;
        }
        if let Some(parent) = app.get_webview("main") {
            if let Ok(url) = viewer_url(&parent) {
                let _ = create_viewer(&parent, url);
            }
        }
    });
}

#[tauri::command]
pub async fn open_media_viewer(webview: Webview, media: String) -> Result<(), String> {
    let window = webview.window();
    if webview.label() != "main"
        || window.label() != "main"
        || media.is_empty()
        || media.len() > 262_144
    {
        return Err("Invalid media selection".into());
    }

    let mut target = viewer_url(&webview)?;
    target.set_fragment(Some(&media));
    let _creation = VIEWER_CREATION.lock().await;
    let viewer = if let Some(viewer) = window.app_handle().get_webview_window(LABEL) {
        if viewer
            .url()
            .is_ok_and(|current| current.origin() == target.origin() && current.path() == PATH)
        {
            let hash = serde_json::json!(format!("#{}", target.fragment().unwrap_or_default()));
            viewer
                .eval(format!(
                    "history.replaceState(null, '', {hash}); dispatchEvent(new Event('hashchange'));"
                ))
                .map_err(|error| error.to_string())?;
        } else {
            viewer.navigate(target).map_err(|error| error.to_string())?;
        }
        viewer
    } else {
        create_viewer(&webview, target).map_err(|error| error.to_string())?
    };

    let show_viewer = || {
        if !viewer.is_visible()? {
            if let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) {
                viewer.set_position(*monitor.position())?;
                viewer.set_size(*monitor.size())?;
            }
        }
        // On Windows, exiting native fullscreen reapplies the saved window placement
        // after hiding. Use the monitor-sized borderless window to avoid that redraw.
        #[cfg(not(windows))]
        viewer.set_fullscreen(true)?;
        viewer.set_always_on_top(true)?;
        viewer.show()?;
        viewer.set_focus()
    };
    if let Err(error) = show_viewer() {
        let _ = viewer.destroy();
        return Err(error.to_string());
    }
    Ok(())
}
