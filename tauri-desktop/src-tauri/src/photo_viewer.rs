use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder};

#[derive(Deserialize, Serialize)]
pub struct Photo {
    url: String,
    name: String,
}

#[tauri::command]
pub async fn open_photo_viewer(
    window: WebviewWindow,
    photos: Vec<Photo>,
    index: usize,
) -> Result<(), String> {
    if window.label() != "main" || index >= photos.len() || photos.len() > 501 {
        return Err("Invalid photo selection".into());
    }
    for photo in &photos {
        let url = url::Url::parse(&photo.url).map_err(|e| e.to_string())?;
        let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
        if !(url.scheme() == "https" || (local && url.scheme() == "http"))
            || !url.username().is_empty()
            || url.password().is_some()
            || photo.url.len() > 8192
            || photo.name.len() > 1024
        {
            return Err("Unsupported photo URL".into());
        }
    }
    let app = window.app_handle();
    let data = serde_json::json!({ "photos": photos, "index": index });
    let viewer = if let Some(viewer) = app.get_webview_window("photo-viewer") {
        viewer
            .eval(format!(
                "window.photoGallery = {data}; window.showGallery?.(window.photoGallery)"
            ))
            .map_err(|e| e.to_string())?;
        viewer
    } else {
        let viewer =
            WebviewWindowBuilder::new(app, "photo-viewer", super::asset_url("photo-viewer.html")?)
                .title("Whithin — Фотографии")
                .visible(false)
                .decorations(false)
                .transparent(true)
                .background_color(tauri::window::Color(0, 0, 0, 0))
                .shadow(false)
                .on_navigation(|url| {
                    url.path() == "/photo-viewer.html"
                        && matches!(
                            (url.scheme(), url.host_str(), url.port()),
                            ("http" | "https", Some("whithin-asset.localhost"), None)
                                | ("whithin-asset", Some("localhost"), None)
                        )
                })
                .initialization_script(format!("window.photoGallery = {data};"))
                .build()
                .map_err(|e| e.to_string())?;
        if let Ok(Some(monitor)) = window.current_monitor() {
            let _ = viewer.set_position(*monitor.position());
            let _ = viewer.set_size(*monitor.size());
        }
        viewer
    };
    if let Err(e) = viewer
        .set_fullscreen(true)
        .and_then(|_| viewer.show())
        .and_then(|_| viewer.set_focus())
    {
        let _ = viewer.destroy();
        return Err(e.to_string());
    }
    Ok(())
}
