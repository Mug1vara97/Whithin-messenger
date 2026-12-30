use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{menu::MenuItem, AppHandle, Emitter, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Clone, Copy, Default, serde::Serialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
pub enum Phase {
    #[default]
    Idle,
    Checking,
    Downloading {
        percent: Option<u8>,
    },
    Ready,
    Installing,
}

struct Pending {
    update: Update,
    bytes: Vec<u8>,
}

static PHASE: Mutex<Phase> = Mutex::new(Phase::Idle);
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static ITEM: OnceLock<MenuItem<Wry>> = OnceLock::new();

pub fn register(item: MenuItem<Wry>) {
    let _ = ITEM.set(item);
}

#[tauri::command]
pub fn desktop_update_status() -> Phase {
    *PHASE.lock().unwrap()
}

fn publish(app: &AppHandle, phase: Phase) {
    *PHASE.lock().unwrap() = phase;
    let _ = app.emit("desktop-update", phase);
    if let Some(item) = ITEM.get() {
        let label = match phase {
            Phase::Idle => "Проверить обновления".into(),
            Phase::Checking => "Проверка обновлений…".into(),
            Phase::Downloading { percent: Some(n) } => format!("Скачивание обновления · {n}%"),
            Phase::Downloading { .. } => "Скачивание обновления…".into(),
            Phase::Ready => "Обновить и перезапустить".into(),
            Phase::Installing => "Установка обновления…".into(),
        };
        let _ = item.set_text(label);
    }
}

pub fn spawn_periodic_check(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        loop {
            let delay = if check(&app, false).await { 1800 } else { 300 };
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
    });
}

pub fn check_now(app: &AppHandle) {
    if matches!(desktop_update_status(), Phase::Ready) {
        install(app, true);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        check(&app, true).await;
    });
}

async fn check(app: &AppHandle, manual: bool) -> bool {
    {
        let mut state = PHASE.lock().unwrap();
        if !matches!(*state, Phase::Idle) {
            return true;
        }
        *state = Phase::Checking;
    }
    publish(app, Phase::Checking);
    match download(app).await {
        Ok(Some(pending)) => {
            *PENDING.lock().unwrap() = Some(pending);
            publish(app, Phase::Ready);
            true
        }
        Ok(None) => {
            publish(app, Phase::Idle);
            if manual {
                notify(
                    app,
                    "Установлена последняя версия Whithin.",
                    MessageDialogKind::Info,
                );
            }
            true
        }
        Err(err) => {
            eprintln!("[updater] {err}");
            publish(app, Phase::Idle);
            if manual {
                notify(
                    app,
                    "Не удалось получить обновление. Попробуйте позже.",
                    MessageDialogKind::Error,
                );
            }
            false
        }
    }
}

async fn download(app: &AppHandle) -> Result<Option<Pending>, tauri_plugin_updater::Error> {
    let Some(update) = app
        .updater_builder()
        .timeout(Duration::from_secs(180))
        .build()?
        .check()
        .await?
    else {
        return Ok(None);
    };
    publish(app, Phase::Downloading { percent: None });
    let mut received = 0u64;
    let mut last = 0;
    // The plugin verifies the signature before returning the bytes. Keep them in
    // memory so a file on disk cannot be substituted between check and install.
    let bytes = update
        .download(
            |size, total| {
                received += size as u64;
                if let Some(total) = total.filter(|n| *n > 0) {
                    let n = (received.saturating_mul(100) / total).min(99) as u8;
                    if n > last {
                        last = n;
                        publish(app, Phase::Downloading { percent: Some(n) });
                    }
                }
            },
            || {},
        )
        .await?;
    Ok(Some(Pending { update, bytes }))
}

#[tauri::command]
pub fn desktop_update_restart(app: AppHandle, window: tauri::WebviewWindow) {
    if window.label() == "main" {
        install(&app, true);
    }
}

pub fn quit(app: &AppHandle) {
    if matches!(desktop_update_status(), Phase::Ready) {
        install(app, false);
    } else if !matches!(desktop_update_status(), Phase::Installing) {
        app.exit(0);
    }
}

fn install(app: &AppHandle, restart: bool) {
    {
        let mut state = PHASE.lock().unwrap();
        if !matches!(*state, Phase::Ready) {
            return;
        }
        *state = Phase::Installing;
    }
    publish(app, Phase::Installing);
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(pending) = PENDING.lock().unwrap().take() else {
            publish(&app, Phase::Idle);
            return;
        };
        let result = pending
            .update
            .clone()
            .restart_after_install(restart)
            .install(&pending.bytes);
        match result {
            Err(err) => {
                eprintln!("[updater] install: {err}");
                if !restart {
                    app.exit(0);
                    return;
                }
                *PENDING.lock().unwrap() = Some(pending);
                publish(&app, Phase::Ready);
                notify(
                    &app,
                    "Не удалось установить обновление. Повторите попытку.",
                    MessageDialogKind::Error,
                );
            }
            Ok(()) if restart => app.restart(),
            Ok(()) => app.exit(0),
        }
    });
}

fn notify(app: &AppHandle, text: &str, kind: MessageDialogKind) {
    app.dialog()
        .message(text)
        .title("Whithin")
        .kind(kind)
        .show(|_| {});
}
